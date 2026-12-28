# Provider and connector artwork

Kno uses the artwork in [assets/Brands](../../assets/Brands) to identify the services people can use. Each name and logo belongs to its respective owner. The licences of the icon collections are listed below. Trademark rights remain with the owners.

## Icon collections

- [Lobe Icons](https://github.com/lobehub/lobe-icons), `@lobehub/icons-static-svg` 1.107.0, [MIT](LobeHub-MIT.txt). The model provider marks, Brave, Figma, GitHub, Google, MCP and Notion come from this collection. Groq uses the orange version of the mark.
- [SVG Logos](https://github.com/gilbarbara/logos) via `@iconify-json/logos` 1.2.21, [CC0](CC0.md). Airtable, Asana, Composio, Confluence, Discord, Dropbox, GitLab, Gmail, Google Calendar, Google Drive, Google Meet, Jira, Linear, LinkedIn, Microsoft, Microsoft Teams, OneDrive, PostgreSQL, Salesforce, Sentry, Slack, Telegram, Todoist, Trello, X, YouTube and Zoom.
- [Simple Icons](https://github.com/simple-icons/simple-icons) 14.15.0, [CC0](CC0.md). Amazon, Google Docs, Google Sheets, Google Slides, Google Tasks and Stripe.

## Service icons

[Actual](https://actual.inc/favicon-light.svg), [AgentMail](https://www.agentmail.to/apple-icon.png), [Honcho](https://honcho.dev/Honcho_Pixel-05.svg), [Orgo](https://www.orgo.ai/icon.svg), [Outlook](https://res.cdn.office.net/assets/mail/pwa/v4/pngs/apple-touch-icon.png) and [Router](https://router.com/apple-icon.png) use the services’ own site icons. Actual uses the foreground shape on a transparent background.

## Adding a service

Save a 96 × 96 PNG with the service's lowercase identifier as its name. Add a matching key in [marks.json](../../assets/Brands/marks.json) and record the source here. Use `template` for a single-colour silhouette that follows text colour. Use `aliases` for equivalent provider or connector identifiers and `hosts` for exact saved-site hostnames. Test the artwork at 16 and 24 points in light, dark and selected rows. The web, Mac and iPhone clients all read this directory.
