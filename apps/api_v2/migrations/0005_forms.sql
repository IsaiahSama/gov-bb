CREATE TABLE "forms" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"form_id" varchar(100) NOT NULL,
	"recipe" json NOT NULL,
	"recipe_sha256" char(64) NOT NULL,
	"version" bigint DEFAULT nextval('content_edit_version_seq') NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "forms_form_id_key" UNIQUE("form_id"),
	CONSTRAINT "forms_recipe_sha256_check" CHECK ("forms"."recipe_sha256" = encode(sha256(convert_to("forms"."recipe"::text, 'UTF8')), 'hex'))
);
