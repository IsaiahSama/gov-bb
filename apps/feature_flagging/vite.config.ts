import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import { nitro } from "nitro/vite";
import tailwindcss from "@tailwindcss/vite";
import { assertDeployedLinkOrigins } from "./build-env";

const preset = process.env.NITRO_PRESET || "aws_amplify";

// Amplify Hosting Compute doesn't pass branch env vars to the SSR Lambda at
// runtime, so non-sensitive values are baked into the bundle at build time via
// Vite's `define`. Runtime code that reads these MUST use the literal form
// `process.env.X` (not the whole `process.env` object) for the substitution to
// apply. Sensitive values (SERVICE_STATUS_ADMIN_TOKEN, SESSION_SECRET,
// GITHUB_OAUTH_CLIENT_ID/SECRET) are intentionally NOT baked — only their
// Secrets Manager ARNs are, and app/server/secrets.ts fetches the real values
// at request time (alpha-infra#202/#203).
export default defineConfig(({ mode, command }) => {
  const env = loadEnv(mode, process.cwd(), "");
  const pick = (key: string, fallback = ""): string =>
    env[key] || process.env[key] || fallback;

  // Refuse to produce a deployed bundle that would link the services table at
  // localhost (#2167) — see build-env.ts, tested in build-env.spec.ts.
  assertDeployedLinkOrigins(command, pick);

  return {
    // Pin the local dev server to a fixed port so it matches the GitHub OAuth
    // App's callback URL and OAUTH_REDIRECT_BASE (http://localhost:3005). A
    // drifting port would break the OAuth redirect_uri match. strictPort fails
    // loudly instead of silently falling back. Ignored by the Amplify build.
    server: { port: 3005, strictPort: true },
    define: {
      // SM-backed secret ARNs (non-sensitive identifiers).
      "process.env.FEATURE_FLAGGING_TOKENS_SECRET_ARN": JSON.stringify(
        pick("FEATURE_FLAGGING_TOKENS_SECRET_ARN"),
      ),
      "process.env.FEATURE_FLAGGING_GITHUB_OAUTH_SECRET_ARN": JSON.stringify(
        pick("FEATURE_FLAGGING_GITHUB_OAUTH_SECRET_ARN"),
      ),
      // service_status API target (not a secret).
      "process.env.FEATURE_FLAGGING_API_URL": JSON.stringify(
        pick("FEATURE_FLAGGING_API_URL"),
      ),
      // Public origins the services table links out to (not secrets). Unset in
      // local dev → app/lib/service-url.ts falls back to the docker-stack
      // origins; a deployed build without them fails above.
      "process.env.LANDING_URL": JSON.stringify(pick("LANDING_URL")),
      "process.env.FORMS_URL": JSON.stringify(pick("FORMS_URL")),
      // Content editor origin. Unset → page toggles offered; set → pages are
      // managed in editor_v2 and the table links there (ADR 0110).
      "process.env.EDITOR_V2_URL": JSON.stringify(pick("EDITOR_V2_URL")),
      // OAuth callback base (not a secret).
      "process.env.OAUTH_REDIRECT_BASE": JSON.stringify(
        pick("OAUTH_REDIRECT_BASE"),
      ),
      // GitHub org — team-membership login check.
      "process.env.GITHUB_ORG": JSON.stringify(pick("GITHUB_ORG")),
      // GitHub team slug whose members may sign in.
      "process.env.GITHUB_TEAM_SLUG": JSON.stringify(pick("GITHUB_TEAM_SLUG")),
      // Amplify branch being built (set by the Amplify build container; unset
      // locally). Slack notifications only send from the `prod` branch.
      "process.env.AWS_BRANCH": JSON.stringify(pick("AWS_BRANCH")),
    },
    plugins: [
      tailwindcss(),
      nitro({
        config: {
          preset,
          ...(preset === "aws_amplify"
            ? { awsAmplify: { runtime: "nodejs24.x" } }
            : {}),
        },
      }),
      tanstackStart({ srcDirectory: "app" }),
      react(),
    ],
  };
});
