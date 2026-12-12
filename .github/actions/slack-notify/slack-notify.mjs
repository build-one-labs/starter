#!/usr/bin/env node
/**
 * Posts a finished workflow run to Slack when it failed, or when it is the first
 * green run after a failure (B1-1876). Called by .github/workflows/slack-notifications.yml,
 * which runs on `workflow_run: completed` for the workflows worth watching.
 *
 * What is reported:
 *  - unattended runs on the repository's default branch: a push, a schedule, or a
 *    run automation started (Nightly dispatching E2E). Never a pull request's run,
 *    and never a run a person dispatched there: they are watching it, and its inputs
 *    may make it check less than the scheduled one (an E2E run of one spec);
 *  - every run of a tag (Publish Tag, B1-1877): a tag push, whose branch GitHub
 *    gives as the tag, and a dispatch titled with the tag ("Publish Tag <version>"),
 *    whoever started it, since any run of a tag publishes that tag;
 *  - only the newest run with an outcome: a run that finishes after a newer one
 *    (runs overtaking each other, a re-run of an old run) is out of date and says
 *    nothing about the branch now;
 *  - `failure`, `timed_out` and `startup_failure` as a failure, every time;
 *  - `success` as a recovery, when the run before it failed: the previous attempt
 *    of the same run (a re-run), or else the previous completed run of the same
 *    workflow on the same branch. Cancelled and skipped runs are not outcomes and
 *    are looked past.
 *
 * Posted by a Slack app (bot), one thread per incident. The first failure is a
 * channel message; further failures of the same workflow on the branch reply in
 * its thread; the recovery replies there too, shown in the channel as well, and
 * the first message is edited to say it was fixed. A workflow broken for days is
 * then one message in the channel, not one per run. A tag is its own incident: a
 * failed publish of 24.3.0-VG.556 is closed by a re-run of it that passes, not by
 * the next tag. The open incident is found in
 * the channel's recent history by the message metadata this script attaches
 * (event type `b1_ci_run`); none found, and a message starts a new thread.
 *
 * Environment:
 *  SLACK_BOT_TOKEN    Bot token (xoxb-…) with chat:write and channels:history
 *                     (groups:history for a private channel), invited to the channel.
 *  SLACK_CHANNEL      Channel ID (C…) to post to.
 *                     Either empty: log a notice and post nothing.
 *  GITHUB_TOKEN       Reads the run history (needs `actions: read`).
 *  GITHUB_EVENT_PATH  The workflow_run event (set by the runner).
 *  GITHUB_API_URL, GITHUB_REPOSITORY  Set by the runner.
 *
 * Node's own fetch only: the action runs before (and without) any install.
 */
/* global console, fetch, URL */
import fs from 'node:fs';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

export const FAILED = new Set(['failure', 'timed_out', 'startup_failure']);
/** Conclusions that say nothing about whether the workflow works. */
export const NOT_AN_OUTCOME = new Set(['cancelled', 'skipped', 'neutral', 'stale', 'action_required', null, undefined]);

/** Events that start a run nobody is sitting in front of. */
export const UNATTENDED = new Set(['push', 'schedule']);

/**
 * The tag a dispatched or called run names in its title, if any. Publish Tag sets
 * `run-name: Publish Tag <version>`, and a dispatch of it runs on whatever ref it
 * was started on (the default branch, for Release & Deploy's "Build images"), so
 * its branch says nothing about which tag it published. A push or scheduled run's
 * title is a commit message, never read this way. Whether the name really is a
 * tag is checked in watchedRef.
 */
export function titledTag(run) {
  if (!run || UNATTENDED.has(run.event)) return null;
  const prefix = `${run.name} `;
  const rest = run.display_title?.startsWith(prefix) ? run.display_title.slice(prefix.length) : '';
  return /^\S+$/.test(rest) ? rest : null;
}

/** What a run is about: the tag its title names, else its branch (a tag push's branch is the tag). */
export const subject = (run) => titledTag(run) ?? run?.head_branch;

/**
 * Whether a run is one this workflow reports on at all. On a branch, any event
 * but a push or a schedule counts only when automation started it: `actor` is who
 * started the run originally (a re-run keeps it, `triggering_actor` would be the
 * person re-running it), so a nightly-dispatched E2E run re-run by hand is still
 * the nightly's. On a tag every run counts: a run of a tag publishes that tag,
 * whoever started it, so a person rebuilding a failed tag closes its incident.
 */
export function isWatched(run, ref, { tag = false } = {}) {
  if (!run || !ref || subject(run) !== ref) return false;
  if (run.event === 'pull_request' || run.event === 'pull_request_target') return false;
  return tag || UNATTENDED.has(run.event) || /\[bot\]$/.test(run.actor?.login ?? '');
}

/** Whether a newer run of the workflow on the branch (or tag) has already finished with an outcome. */
export function isSuperseded(run, runs, { tag = false } = {}) {
  return runs.some(
    (other) =>
      other.id !== run.id &&
      new Date(other.created_at) > new Date(run.created_at) &&
      isWatched(other, subject(run), { tag }) &&
      !NOT_AN_OUTCOME.has(other.conclusion)
  );
}

/**
 * The run's verdict: 'failure', 'recovered' or null (post nothing).
 * `previous` is the conclusion of whatever ran before it — see previousOutcome.
 */
export function decide(conclusion, previous) {
  if (FAILED.has(conclusion)) return 'failure';
  if (conclusion === 'success' && FAILED.has(previous)) return 'recovered';
  return null;
}

/**
 * The conclusion this run is compared with: the latest earlier attempt of the
 * same run that has an outcome, else the latest earlier completed run of the
 * workflow on the branch that has one. `attempts` are conclusions of attempts
 * 1..n-1 in order; `runs` are completed runs, newest first, as the API lists them.
 */
export function previousOutcome(run, attempts, runs, { tag = false } = {}) {
  for (let i = attempts.length - 1; i >= 0; i--) if (!NOT_AN_OUTCOME.has(attempts[i])) return attempts[i];
  const earlier = runs.find(
    (other) =>
      other.id !== run.id &&
      new Date(other.created_at) < new Date(run.created_at) &&
      isWatched(other, subject(run), { tag }) &&
      !NOT_AN_OUTCOME.has(other.conclusion)
  );
  return earlier ? earlier.conclusion : null;
}

export const METADATA_TYPE = 'b1_ci_run';

/** What identifies an incident: one workflow on one branch (or tag) of one repository. */
export const incidentKey = (run, repository) => ({
  repository,
  workflow_id: String(run.workflow_id),
  branch: subject(run)
});

/**
 * The incident message of this workflow still open in the channel, if any: the
 * newest top-level message carrying our metadata for the same key, when it is
 * still failing. `messages` is conversations.history, newest first. A newer
 * message for the key that is already fixed means there is no open incident.
 */
export function openIncident(messages, key) {
  for (const msg of messages) {
    const meta = msg.metadata;
    if (meta?.event_type !== METADATA_TYPE) continue;
    const p = meta.event_payload ?? {};
    if (p.repository !== key.repository || p.workflow_id !== key.workflow_id || p.branch !== key.branch) continue;
    return p.state === 'failing' ? msg : null;
  }
  return null;
}

/**
 * The verdict once the channel is known: a success that finds its workflow's
 * incident still open closes it, even when the run before it did not fail. That
 * heals an incident whose recovery was never posted (its notify job failed, or
 * the recovering run was a person's own and not reported), which would otherwise
 * stay "failing" and swallow the next real failure as a quiet thread reply.
 */
export function healed(verdict, conclusion, open) {
  return verdict ?? (conclusion === 'success' && open ? 'recovered' : null);
}

/**
 * What to do in Slack for a verdict, given the open incident (or null):
 *  post   — a new channel message (a new incident, or a recovery whose incident
 *           is too old to be found);
 *  reply  — a reply in the incident's thread, `broadcast` to the channel too;
 *  close  — whether the incident message is then edited to say it was fixed.
 */
export function plan(verdict, open) {
  if (!open) return { action: 'post', close: false, broadcast: false };
  if (verdict === 'failure') return { action: 'reply', close: false, broadcast: false };
  return { action: 'reply', close: true, broadcast: true };
}

/** Slack mrkdwn needs &, < and > escaped in text it did not write. */
export const escape = (text) =>
  String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');

/** The Slack message (text and blocks) for a verdict. */
export function message(verdict, run, repository, { tag = false } = {}) {
  const sha = run.head_sha.slice(0, 7);
  const commit = `<${run.repository?.html_url ?? `https://github.com/${repository}`}/commit/${run.head_sha}|${sha}>`;
  const commitTitle = escape((run.head_commit?.message ?? '').split('\n')[0]);
  // Only a push is someone's doing: a scheduled or dispatched run would otherwise
  // name whoever last merged, who has nothing to do with it.
  const who = run.event === 'push' ? escape(run.head_commit?.author?.name ?? run.actor?.login ?? '') : '';
  const attempt = run.run_attempt > 1 ? ` (attempt ${run.run_attempt})` : '';
  const link = `<${run.html_url}|run #${run.run_number}${attempt}>`;
  const what =
    verdict === 'failure'
      ? `:x: *${escape(run.name)}* ${run.conclusion === 'failure' ? 'failed' : escape(run.conclusion.replace('_', ' '))}`
      : `:white_check_mark: *${escape(run.name)}* is green again`;
  const text = `${what} on ${tag ? 'tag ' : ''}\`${escape(subject(run))}\` in ${escape(repository)} — ${link}`;
  const detail = [
    `${commit}${commitTitle ? ` ${commitTitle}` : ''}`,
    who && `by ${who}`,
    `trigger: ${escape(run.event)}`
  ]
    .filter(Boolean)
    .join(' · ');
  return {
    text,
    blocks: [
      { type: 'section', text: { type: 'mrkdwn', text } },
      { type: 'context', elements: [{ type: 'mrkdwn', text: detail }] }
    ]
  };
}

/** The incident message once fixed: its own text, marked fixed by `run`. */
export function closedIncident(original, run) {
  const fixed = `:white_check_mark: Fixed by <${run.html_url}|run #${run.run_number}>`;
  const blocks = Array.isArray(original.blocks) ? original.blocks : [];
  return {
    text: `${fixed} — ${original.text ?? ''}`,
    blocks: [{ type: 'section', text: { type: 'mrkdwn', text: fixed } }, ...blocks]
  };
}

async function slack(method, body, token) {
  const get = method === 'conversations.history';
  const url = new URL(`https://slack.com/api/${method}`);
  if (get) for (const [name, value] of Object.entries(body)) url.searchParams.set(name, String(value));
  const response = await fetch(url, {
    method: get ? 'GET' : 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      ...(get ? {} : { 'content-type': 'application/json; charset=utf-8' })
    },
    ...(get ? {} : { body: JSON.stringify(body) })
  });
  const result = await response.json().catch(() => ({ ok: false, error: `HTTP ${response.status}` }));
  // Slack answers 200 with ok: false and a reason: not_in_channel, missing_scope, invalid_auth, …
  if (!result.ok)
    throw new Error(`Slack ${method}: ${result.error}${result.needed ? ` (needs ${result.needed})` : ''}`);
  return result;
}

/** GitHub's REST API. `optional`: a 404 is null rather than an error. */
async function github(pathname, { optional = false } = {}) {
  const response = await fetch(`${process.env.GITHUB_API_URL || 'https://api.github.com'}${pathname}`, {
    headers: {
      accept: 'application/vnd.github+json',
      authorization: `Bearer ${process.env.GITHUB_TOKEN}`,
      'x-github-api-version': '2022-11-28'
    }
  });
  if (optional && response.status === 404) return null;
  if (!response.ok) throw new Error(`GitHub ${pathname}: HTTP ${response.status} ${await response.text()}`);
  return response.json();
}

/**
 * The ref a run is watched on, and whether it is a tag: the default branch, or a
 * tag of that name. The name is the run's subject: the tag its title names, else
 * its branch. A workflow_run event does not say whether a `head_branch` is a
 * branch or a tag, so anything but the default branch is looked up as a tag.
 * null: neither, so the run is not reported. Pull request runs are not even looked up.
 */
export async function watchedRef(run, defaultBranch, tagExists) {
  const none = { ref: null, tag: false };
  const name = subject(run);
  if (!run || !name || run.event === 'pull_request' || run.event === 'pull_request_target') return none;
  if (name === defaultBranch) return { ref: defaultBranch, tag: false };
  return (await tagExists(name)) ? { ref: name, tag: true } : none;
}

async function main() {
  const event = JSON.parse(fs.readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8'));
  const run = event.workflow_run;
  const repository = process.env.GITHUB_REPOSITORY;
  const defaultBranch = event.repository?.default_branch;

  const tagExists = async (name) =>
    (await github(`/repos/${repository}/git/ref/tags/${name.split('/').map(encodeURIComponent).join('/')}`, {
      optional: true
    })) !== null;
  const { ref, tag } = await watchedRef(run, defaultBranch, tagExists);
  if (!isWatched(run, ref, { tag })) {
    console.log(
      `Not reported: ${run?.event} run on ${subject(run)} by ${run?.actor?.login} (only unattended runs on ${defaultBranch} or a tag).`
    );
    return;
  }

  // A tag's runs are its pushes and the dispatches naming it, which run on other
  // branches: list them all and pick the tag's by subject.
  const filter = tag ? '' : `branch=${encodeURIComponent(ref)}&`;
  const { workflow_runs: runs } = await github(
    `/repos/${repository}/actions/workflows/${run.workflow_id}/runs?${filter}status=completed&per_page=${tag ? 100 : 30}`
  );
  if (isSuperseded(run, runs, { tag })) {
    console.log(`Not reported: a newer ${run.name} run on ${ref} has already finished.`);
    return;
  }

  let verdict = decide(run.conclusion, null);
  if (!verdict && run.conclusion === 'success') {
    const attempts = [];
    for (let n = 1; n < run.run_attempt; n++)
      attempts.push((await github(`/repos/${repository}/actions/runs/${run.id}/attempts/${n}`)).conclusion);
    verdict = decide(run.conclusion, previousOutcome(run, attempts, runs, { tag }));
  }
  const notReported = () =>
    console.log(`Not reported: ${run.name} #${run.run_number} ended ${run.conclusion}, and nothing failed before it.`);

  const token = process.env.SLACK_BOT_TOKEN;
  const channel = process.env.SLACK_CHANNEL;
  if (!token || !channel) {
    if (!verdict) return notReported();
    console.log(
      `::notice::${run.name} #${run.run_number} is a ${verdict}, but Slack is not configured: store the secrets slack-ci-bot-token and slack-ci-channel.`
    );
    return;
  }

  const key = incidentKey(run, repository);
  const { messages } = await slack('conversations.history', { channel, limit: 200, include_all_metadata: true }, token);
  const open = openIncident(messages ?? [], key);
  verdict = healed(verdict, run.conclusion, open);
  if (!verdict) return notReported();
  const { action, close, broadcast } = plan(verdict, open);
  const state = verdict === 'failure' ? 'failing' : 'fixed';
  const metadata = { event_type: METADATA_TYPE, event_payload: { ...key, state } };

  if (action === 'post') {
    await slack('chat.postMessage', { channel, ...message(verdict, run, repository, { tag }), metadata }, token);
  } else {
    await slack(
      'chat.postMessage',
      { channel, thread_ts: open.ts, reply_broadcast: broadcast, ...message(verdict, run, repository, { tag }) },
      token
    );
  }
  if (close)
    await slack(
      'chat.update',
      {
        channel,
        ts: open.ts,
        ...closedIncident(open, run),
        metadata: { ...metadata, event_payload: { ...key, state } }
      },
      token
    );
  console.log(
    `Posted the ${verdict === 'failure' ? 'failure' : 'recovery'} of ${run.name} #${run.run_number} to Slack (${action === 'post' ? 'new message' : 'in its thread'}${close ? ', marked fixed' : ''}).`
  );
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.log(`::error::${error.message}`);
    process.exit(1);
  });
}
