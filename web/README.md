# Good Bot product site

Run `make web-preview` at the repository root with Node and GNU Make. Open
http://127.0.0.1:4173/good_bot/ and stop the server with Ctrl+C. Run
`make web-test` for the static checks. No npm install, account or API access
is needed for those commands.

## Editing copy

- Edit [content/site.json](content/site.json) for navigation, search snippets, introduction, setup, documentation links and FAQ. Keep the order of navigation labels. Links in docPaths are relative to the site base. Prefix a repository file with @.
- Each slug in pages has a matching JSON file. Edit heading, description and sections for the guide. Keep heading and description unique and specific to the reader's question.
- The demo uses prompt, answer, body, quote and calls from guides with demo enabled. Write original fictional exchanges and use only .example domains. Never paste real posts, screenshots, account names, URLs from your installation or credentials. Verify tool names against the Worker. The examples are static and never call a server.
- Use plain text. The generator escapes HTML. Preserve slugs on published pages so existing links continue to work. Rebuild after editing. Check the rendered HTML and both agent documents before submitting changes.
- Contributor changes use `make fmt` and `make check` after `make install`. The layout lives in build.mjs and site.css. demo.js progressively enhances the examples. With JavaScript disabled all five are readable.

## Build and hosting

`make web` produces a standalone web/dist directory. Only that directory is
public output. The repository, local console and Worker are separate.
The default base is https://matthewdeanmartin.github.io/good_bot/.
To use a different HTTPS directory supply the trailing slash, for example
`make web PUBLIC_URL=https://example.org/`. Use the same setting for tests
and preview. This command does not publish anything.

Each guide has its own crawlable HTML, title, description, canonical URL,
social metadata and structured data. The build generates sitemap.xml,
robots.txt, llms.txt and llms-full.txt from the same sources.
For subdirectory deployments the domain owner controls root /robots.txt.
Submit the deployed sitemap directly and link the project-scoped agent index
when the site is live. There is no tracking or third-party content.

## Publishing on GitHub Pages

[Publish product site](../.github/workflows/pages.yml) builds and publishes
on pushes to main that change the content, generator, CSS, JavaScript, SVG
assets or Pages workflow. Update its paths if you add another build input.
Editing documentation, tests, the preview server, the Angular console or the
Worker alone does not trigger Pages. The repository's regular CI runs separately.

The build runs `make web-test web` without installing project dependencies.
Only web/dist is uploaded. The deploy job has Pages and OIDC permissions
and uses the github-pages environment. For a retry, run **Publish product
site** from the Actions tab on main. No Cloudflare deployment is involved.
