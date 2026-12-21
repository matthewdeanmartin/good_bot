# good_bot: every command lives here. `make help` lists them.
#
# If you'd type a command twice, it gets a target. CI runs the same targets
# (`make check`, `make audit`). Integration tests run only on the developer machine.
#
# Setup targets (`make setup-*`, `make secrets`) create cloud resources or write
# secrets; `make check` and `make deploy-check` are safe to run any time.
#
# GNU make 3.81 compatible (Git Bash on Windows): no .ONESHELL, no `file`.

SHELL := /bin/bash
.DEFAULT_GOAL := help

# Wrangler phones home by default; nothing here needs that.
export WRANGLER_SEND_METRICS := false

WORKER   := worker
UI       := owner-ui
HARNESS  := harness
PACKAGES := $(WORKER) $(UI) $(HARNESS)

# Which deployment a target acts on. Empty means production:
#   make deploy             -> good-bot
#   make deploy ENV=staging -> good-bot-staging
# One-sided on purpose: the dangerous direction is the one you have to type.
ENV ?=
ifeq ($(ENV),)
  ENV_FLAG := --env=""
  ENV_NAME := production
  DB_NAME  := good_bot
else
  ENV_FLAG := --env $(ENV)
  ENV_NAME := $(ENV)
  DB_NAME  := good_bot_$(ENV)
endif

# Pinned run-time tools (actions.lock covers only `uses:`).
ACTIONLINT_VERSION := v1.7.12
ZIZMOR_VERSION     := 1.33.1
# kaclm is published as keepachangelog-manager-fork. Validation only: no releases from here.
KACLM := uvx --from keepachangelog-manager-fork==6.10.1 kaclm

# Worker secrets, set with `make secrets`. Each arrives in the sprint noted.
SECRETS := OWNER_ACTORS TOKEN_MASTER_KEY

PROFILE = wrangler.$(ENV_NAME).local.toml
REMOTE = --config $(PROFILE) $(ENV_FLAG)

.PHONY: help
help:
	@echo "    make personal-install      Install only Worker and local console dependencies"
	@echo "    make provision ENV=staging Create D1 and queue, configure client registrations"
	@echo "    make configure ENV=staging Edit local deployment settings for existing resources"
	@echo "    make profile / profile-check   Render private configuration / dry run (set ENV)"
	@echo "    make personal-deploy ENV=staging   Deploy a personal staging instance"
	@echo "    make portable             Serve the console at https://goodbot.localhost:8843"
	@echo "    make web / web-preview / web-test   Build, serve or test the public site"
	@echo "    make cf-login / cf-whoami   Sign in to Wrangler or check the Cloudflare account"
	@echo "    make site-build / site / site-api   Build, serve goodbot.local and run its local Worker"
	@echo "    make test-site         Test the local HTTPS session proxy"
	@echo "    make site-host         Optional hosts entry for goodbot.local (requires privileges)"
	@echo "    make site-cert         Issue local mkcert certificate for goodbot.local"
	@echo "good_bot targets (add ENV=staging to act on staging)"
	@echo ""
	@echo "  Quality gates"
	@echo "    make check             Everything CI's check job runs: format, actions, worker, owner-ui, harness"
	@echo "    make fmt               Format the repo with prettier"
	@echo "    make fmt-check         Fail on unformatted files"
	@echo "    make lint              ESLint (zero warnings) in every package"
	@echo "    make typecheck         tsc in every package"
	@echo "    make test              Unit tests in every package"
	@echo "    make coverage          Unit tests with coverage thresholds"
	@echo "    make worker-snapshots  Refresh Worker catalogue and budget snapshots"
	@echo "    make test-integration  Worker + mastodon_mock (needs uv, SCALE_PORT=3111 by default)"
	@echo "    make audit             npm audit (high+) on runtime dependencies"
	@echo "    make changelog-check   Validate CHANGELOG.md with kaclm (needs uv)"
	@echo "    make changelog-add TYPE=added MSG=\"...\"  Add an [Unreleased] entry"
	@echo "    make lint-actions      actionlint + zizmor over .github/workflows (needs go, uv)"
	@echo "    make actions-lock-verify  Verify .github/workflows/actions.lock online (needs gh)"
	@echo "    make actions-relock    Re-pin after bumping an action tag (needs gh)"
	@echo ""
	@echo "  Local development"
	@echo "    make install           npm ci in every package"
	@echo "    make dev               Run the Worker on 127.0.0.1:8787 (local D1, worker/.dev.vars)"
	@echo "    make dev-vars          Write worker/.dev.vars for local dev (DEV_OWNER=user@host)"
	@echo "    make master-key        Print a fresh TOKEN_MASTER_KEY (for make secrets)"
	@echo "    make theme             Compile the shared USWDS theme and build identity"
	@echo "    make storybook         Serve Angular stories on 127.0.0.1:6006"
	@echo "    make storybook-build   Build the offline component catalogue"
	@echo "    make owner-ui          Serve the localhost Owner UI (WORKER_ORIGIN selects the API)"
	@echo "    make mocks             Run the base mock fixture (2 origins) until Ctrl-C"
	@echo "    make mocks-scale       Run the 20-account mock fixture (3 origins) until Ctrl-C"
	@echo "    make mocks-render      Write the fixtures' seed TOML to harness/.run/"
	@echo "    make types             Regenerate worker/worker-configuration.d.ts"
	@echo "    make d1-migrate-local  Apply migrations to the local dev D1"
	@echo "    make clean             Remove build output, coverage and caches"
	@echo ""
	@echo "  Cloudflare (ENV=staging or production by default)"
	@echo "    make deploy-check      Dry-run deploy of both environments (no upload)"
	@echo "    make setup-db          Create the D1 database for ENV (use the id with make configure)"
	@echo "    make setup-queue       Create the prep queue for ENV"
	@echo "    make poll-local        Trigger one prep tick on the local development Worker"
	@echo "    make d1-migrate        Apply migrations to the remote D1 for ENV"
	@echo "    make secrets           Set each Worker secret for ENV (prompts; values never echoed)"
	@echo "    make secrets-list      List secret names set on ENV"
	@echo "    make deploy            Deploy the Worker to ENV"
	@echo "    make tail              Stream logs from ENV"

# --- install ---------------------------------------------------------------

.PHONY: install
install:
	npm ci
	@for p in $(PACKAGES); do echo "== npm ci: $$p"; (cd $$p && npm ci) || exit 1; done

# --- quality gates ---------------------------------------------------------

.PHONY: check
check: test-site web-test fmt-check changelog-check lint-actions check-worker check-owner-ui check-harness
	@echo "make check: all gates passed"

.PHONY: check-worker check-owner-ui check-harness
.PHONY: worker-snapshots
worker-snapshots:
	cd $(WORKER) && npx vitest run --update
check-worker:
	cd $(WORKER) && npm run check
check-owner-ui:
	cd $(UI) && npm run check
check-harness:
	cd $(HARNESS) && npm run check

.PHONY: fmt fmt-check
fmt:
	npx prettier --write .
fmt-check:
	npx prettier --check .

.PHONY: lint typecheck test coverage
lint:
	@for p in $(PACKAGES); do echo "== lint: $$p"; (cd $$p && npm run lint) || exit 1; done
typecheck:
	@for p in $(PACKAGES); do echo "== typecheck: $$p"; (cd $$p && npm run typecheck) || exit 1; done
test:
	@for p in $(PACKAGES); do echo "== test: $$p"; (cd $$p && npm test) || exit 1; done
coverage:
	cd $(WORKER) && npm run test:coverage
	cd $(UI) && npm test
	cd $(HARNESS) && npm run test:coverage

.PHONY: test-integration
test-integration:
	cd $(HARNESS) && npm run test:integration

.PHONY: audit
audit:
	npm audit --audit-level=high --omit=dev
	@for p in $(PACKAGES); do echo "== audit: $$p"; (cd $$p && npm audit --audit-level=high --omit=dev) || exit 1; done

.PHONY: lint-actions actions-lock actions-relock actions-lock-verify
# zizmor reads .github/workflows/actions.lock only inside a git work tree; outside
# one every tag ref looks unpinned. CI always runs in a checkout.
lint-actions:
	go run github.com/rhysd/actionlint/cmd/actionlint@$(ACTIONLINT_VERSION) $(wildcard .github/workflows/*.yml)
	@if git rev-parse --is-inside-work-tree >/dev/null 2>&1; then 	  uvx zizmor==$(ZIZMOR_VERSION) --offline --min-confidence medium .github/workflows; 	else 	  echo "lint-actions: not a git repo yet; skipping zizmor (it needs git to read actions.lock)"; 	fi
actions-lock:
	gh actions-lock --no-interactive
actions-relock:
	gh actions-lock --relock --no-interactive
actions-lock-verify:
	gh actions-lock --verify

# Changelog: entries go in [Unreleased]. Releases aren't cut here (no artifacts are published).
.PHONY: changelog-check changelog-add
changelog-check:
	$(KACLM) validate
changelog-add:
	@test -n "$(TYPE)" -a -n "$(MSG)" || { echo 'usage: make changelog-add TYPE=added|changed|deprecated|removed|fixed|security MSG="..."'; exit 2; }
	$(KACLM) add -t $(TYPE) -m "$(MSG)"

# --- local development -----------------------------------------------------

.PHONY: dev dev-vars master-key owner-ui mocks mocks-scale mocks-render types d1-migrate-local
# Local dev secrets live in worker/.dev.vars (gitignored; wrangler dev reads it).
# Defaults suit the base mock fixture: `make mocks` + `make dev` + `make owner-ui`,
# then sign in as me@127.0.0.1:3101 (token tok_a_me). Override with DEV_OWNER=...
DEV_OWNER ?= me@127.0.0.1:3101
dev: dev-vars d1-migrate-local
	cd $(WORKER) && npx wrangler dev --ip 127.0.0.1 --port 8787 --var OWNER_UI_ORIGIN:http://127.0.0.1:4280
dev-vars:
	@if [ -f $(WORKER)/.dev.vars ]; then echo "dev-vars: keeping existing $(WORKER)/.dev.vars"; else 	  { echo "OWNER_ACTORS=$(DEV_OWNER)"; 	    echo "TOKEN_MASTER_KEY=$$(node -e "console.log(require('crypto').randomBytes(32).toString('base64'))")"; 	    echo "ALLOW_HTTP_LOOPBACK=true"; } > $(WORKER)/.dev.vars; 	  echo "dev-vars: wrote $(WORKER)/.dev.vars for owner $(DEV_OWNER)"; fi
master-key:
	@node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
# Pass a trusted Worker origin explicitly when serving the UI for staging.
WORKER_ORIGIN ?= http://127.0.0.1:8787
export WORKER_ORIGIN
.PHONY: site-build site site-cert site-api site-host
site-host:
	@node scripts/site-host.mjs
site-cert:
	mkdir -p .run
	mkcert -cert-file .run/site.pem -key-file .run/site.key goodbot.localhost goodbot.local 127.0.0.2
.PHONY: test-site
test-site:
	node --test scripts/*.test.mjs
.PHONY: theme storybook storybook-build
theme:
	cd $(UI) && npm run theme
storybook:
	cd $(UI) && npm run storybook
storybook-build:
	cd $(UI) && npm run storybook:build
site-build: theme
	cd $(UI) && npx ng build --output-path ../.run/owner-ui --define "GOOD_BOT_API=$$(node -p 'JSON.stringify(new URL(process.env.WORKER_ORIGIN).origin)')"
	node -e "require('node:fs').writeFileSync('.run/owner-ui/api-origin',new URL(process.env.WORKER_ORIGIN).origin)"
site:
	node scripts/site.mjs
SITE_ORIGIN ?= https://goodbot.local
site-api: dev-vars d1-migrate-local
	cd $(WORKER) && npx wrangler dev --ip 127.0.0.1 --port 8787 --var OWNER_UI_ORIGIN:$(SITE_ORIGIN)
owner-ui: theme
	cd $(UI) && npx ng serve --define "GOOD_BOT_API=$$(node -p 'JSON.stringify(new URL(process.env.WORKER_ORIGIN).origin)')"
mocks:
	cd $(HARNESS) && npm run mocks
mocks-scale:
	cd $(HARNESS) && npm run mocks:scale
mocks-render:
	cd $(HARNESS) && npm run mocks:render
types:
	cd $(WORKER) && npm run types:generate
d1-migrate-local:
	cd $(WORKER) && npx wrangler d1 migrations apply good_bot --local

.PHONY: clean
clean:
	rm -rf $(UI)/dist $(UI)/.angular $(UI)/coverage $(WORKER)/coverage $(WORKER)/.wrangler/deploy-check* $(HARNESS)/coverage $(HARNESS)/.run

# --- Personal installations and public site
.PHONY: personal-install provision configure profile profile-check personal-deploy portable web web-preview web-test
personal-install:
	cd worker && npm ci
	cd owner-ui && npm ci
provision:
	@test "$(ENV)" = staging || { echo 'Use make provision ENV=staging'; exit 2; }
	node scripts/self-host.mjs provision staging
configure:
	node scripts/self-host.mjs configure $(ENV_NAME)
profile:
	node scripts/self-host.mjs render $(ENV_NAME)
profile-check: profile
	cd worker && npx wrangler deploy --dry-run $(REMOTE)
personal-deploy: profile-check
	@test "$(ENV)" = staging || { echo 'Personal deploy requires ENV=staging'; exit 2; }
	cd worker && npm run typecheck && npm run lint && npm run test:coverage
	cd owner-ui && npm run typecheck && npm test
	$(publish_worker)
portable:
	node scripts/site.mjs --portable
web:
	node web/build.mjs
web-preview: web
	node web/preview.mjs
web-test:
	node --test web/build.test.mjs

# --- Cloudflare ------------------------------------------------------------

.PHONY: cf-login cf-whoami deploy-check setup-db d1-migrate secrets secrets-list deploy tail
cf-login:
	cd $(WORKER) && npx wrangler login
cf-whoami:
	cd $(WORKER) && npx wrangler whoami
deploy-check:
	cd $(WORKER) && npm run deploy:check && npm run deploy:check:staging
.PHONY: setup-queue poll-local
setup-queue:
	cd $(WORKER) && npx wrangler queues create good-bot-prep$(if $(ENV),-$(ENV)) $(ENV_FLAG)
poll-local:
	curl --fail --silent --show-error 'http://127.0.0.1:8787/cdn-cgi/handler/scheduled'
setup-db:
	@echo "Creating D1 database $(DB_NAME) for $(ENV_NAME). Run make configure with the same ENV afterwards."
	cd $(WORKER) && npx wrangler d1 create $(DB_NAME) --no-update-config
d1-migrate: profile
	cd $(WORKER) && npx wrangler d1 migrations apply $(DB_NAME) --remote $(REMOTE)
secrets:
	@echo "Setting secrets on $(ENV_NAME). Wrangler prompts for each value; nothing is echoed or stored here."
	@for s in $(SECRETS); do (cd $(WORKER) && npx wrangler secret put $$s $(ENV_FLAG)) || exit 1; done
secrets-list:
	cd $(WORKER) && npx wrangler secret list $(ENV_FLAG)
define publish_worker
	@echo "Deploying to $(ENV_NAME)"
	cd $(WORKER) && npx wrangler d1 migrations apply $(DB_NAME) --remote $(REMOTE)
	cd $(WORKER) && npx wrangler deploy $(REMOTE)
endef
deploy: check profile
	$(publish_worker)
tail:
	cd $(WORKER) && npx wrangler tail $(ENV_FLAG)
