# Owner console • four sprints

## 1. Research and foundation

Spudcode's ui/uswds.scss imports individual packages. Its ui/shell.js links a
ten-character revision to the full GitHub commit. Keep both patterns. Use the
[USWDS developer guide](https://designsystem.digital.gov/documentation/getting-started-for-developers/)
and the local uswds/packages component templates. Configure core once and
compile just the modules the console uses. Use local assets and system fonts.
Skip the federal banner and identifier because Good Bot is a personal project.
Angular owns behavior and native controls. Never run a second DOM initializer.
Acceptance requires the same styles in Angular and Storybook under the local CSP.

## 2. Navigation and recovery

Provide a skip link, visible current section, public Help and build identity.
Give Control its own destination. Previously both Control and Courier loaded
CourierPage. Rebuilding the local site can also remove lazy chunks needed by a
tab still open. Keep this small set of screens in the initial build.
Follow [USWDS alerts](https://designsystem.digital.gov/components/alert/).
Bound requests, announce failures safely, offer recovery and distinguish failed
loads from empty lists. Exercise denied navigation, failed requests and retry.

## 3. Owner workflows

Prioritize account identity, health, permissions and actions. Keep settings
readable at narrow widths. Explain scopes before consent. Expose the difference
between granting an agent access, connecting the bot and stopping agents.
Test failed saves, stale state, revocation, OAuth and anonymous Help.

## 4. Catalogue and acceptance

Use [Storybook for Angular with Vite](https://storybook.js.org/docs/get-started/frameworks/angular-vite)
with standalone components, synthetic fixtures and no live credentials.
Build static stories in the quality gate. Exercise keyboard paths, mobile
layouts, page transitions, known failure states and the local HTTPS build.
Track ongoing scenarios in [use_case_journey.md](../use_case_journey.md).
