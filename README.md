# PodHop

[Open Today](https://metavirus.github.io/mtg-events-chatgpt/#today) to compare
nearby Magic games, start times, store hours and directions. Events covers
future dates; Places is the venue reference. Commander is a preference,
not a filter on what belongs in the calendar.

- [Current handoff](CURRENT_FRONTIER.md) and [roadmap](docs/WORK_BACKLOG.md)
- [Operations and recovery](docs/OPERATIONS.md)
- [Product rules](docs/PROJECT_CONTEXT.md) and [change control](docs/CHANGE_CONTROL.md)

The static app reads Supabase. GitHub Actions runs the scheduled surveys.
Omniscience handles private Discord interpretation and saved-plan polling.
Never publish recovery exports, saved sessions, private notes or Discord text.

For local development run `.\.venv\Scripts\python.exe -m http.server 8000 --bind 127.0.0.1`
from the project root, then open http://127.0.0.1:8000/#today.
Use [environment checks](docs/ENVIRONMENT_READINESS.md) for missing dependencies.

[Previous crawler notes](https://github.com/metavirus/mtg-events-chatgpt/blob/5f825f7/README.md)
