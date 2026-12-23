-- B1-2037: a copy of the organization's users, for SQL joins on user names.
-- The framework's sync (the auth-users/sync server action) fills it from b1-auth's
-- GET /api/user-directory, and marks users who left as deleted instead of removing them.
-- The trigger below lets only the sync (a transaction that ran SET LOCAL
-- b1.auth_users_sync = 'on') add rows or change its columns; nobody may delete one. The
-- application may add columns of its own and update those.
-- Added by the Build.One update (migration B1-2037-auth-users-table).
-- https://linear.app/buildonelabs/issue/B1-2037
CREATE TABLE "auth_users" (
	"id" text PRIMARY KEY NOT NULL,
	"display_name" text NOT NULL,
	"email" text,
	"active" boolean DEFAULT true NOT NULL,
	"deleted" boolean DEFAULT false NOT NULL,
	"source_updated_at" timestamp with time zone,
	"synced_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "auth_users_sync_guard"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
	-- The framework's sync sets this marker for its own transaction, and may do anything.
	IF coalesce(current_setting('b1.auth_users_sync', true), '') = 'on' THEN
		RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
	END IF;
	-- Anyone else may update the application's own columns, and nothing more: no rows added
	-- or deleted, and the columns the sync copies from b1-auth left as they are.
	IF TG_OP = 'UPDATE'
		AND (NEW.id, NEW.display_name, NEW.email, NEW.active, NEW.deleted, NEW.source_updated_at, NEW.synced_at)
			IS NOT DISTINCT FROM (OLD.id, OLD.display_name, OLD.email, OLD.active, OLD.deleted, OLD.source_updated_at, OLD.synced_at)
	THEN
		RETURN NEW;
	END IF;
	RAISE EXCEPTION 'auth_users: % is refused. Users are added, changed and marked deleted only by the framework''s sync from b1-auth; an application may update only its own columns (B1-2037)', TG_OP
		USING ERRCODE = 'insufficient_privilege';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "auth_users_sync_guard_rows" BEFORE INSERT OR UPDATE OR DELETE ON "auth_users"
	FOR EACH ROW EXECUTE FUNCTION "auth_users_sync_guard"();
--> statement-breakpoint
CREATE TRIGGER "auth_users_sync_guard_truncate" BEFORE TRUNCATE ON "auth_users"
	FOR EACH STATEMENT EXECUTE FUNCTION "auth_users_sync_guard"();
