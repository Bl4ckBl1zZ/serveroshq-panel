# Translations

ServerOS speaks English, Spanish, German, Hindi, Korean and Simplified Chinese (`locales` in `src/server/config/app.ts`).
English is the source: every other language lives in `lang/{code}.json`,
keyed by the English text. A string with no translation shows in English.

## Writing a translatable string

- **React (`src/ui`):** `trans('Machines')` from `@/ui/lib/i18n`, or the `trans` from
  `useTrans()` in a component (it follows the page's language).
- **Server (`src/server`: toasts, validation, emails):** `__('Machines')`.

Placeholders use the `:name` form: `trans('Ask :name about ServerOS', { name })`.
Keep keys as whole sentences, so translators see the full thought.

## Adding the translations

Add the English key with its translation to `lang/es.json`, `lang/de.json`,
`lang/hi.json`, `lang/ko.json` and `lang/zh-CN.json`, anywhere in the file, then run
`npm run lang:sort`. The files are kept in one order so two pull requests
that add strings rarely touch the same lines, and a test fails when a file is
out of order.

If a merge or rebase still conflicts in these files, run `npm run lang:merge`
while the conflict is open. It keeps both sides' strings, takes yours where
the two disagree, and marks the files resolved. Check afterwards that a string
`main` removed on purpose hasn't come back.

Spanish uses "tú", like
the panel's casual English. German uses "Sie", which German speakers expect
from tools like this. Hindi uses "आप" and writes everyday tech words the way
Indian developers say them (सर्वर, ऐप, डिप्लॉय), keeping product names, code
and `:placeholders` in English. Korean (`ko`) uses 해요체 for sentences and
noun phrases for labels and buttons, keeps product names, code and
`:placeholders` in English, and writes everyday tech words the way Korean
developers do (서버, 앱, 배포, 백업). Simplified Chinese (`zh-CN`) uses 你 for the
reader, keeps product names, code and `:placeholders` in English, and prefers
common mainland technical wording (服务器, 应用, 部署). Machine drafts are fine
to start; have a native speaker check the pages people see most.

The framework's own messages (validation, passwords, sign-in) are in
`src/server/lang/{code}/*.json`, one file per group, first taken from
`laravel-lang`. Edit them there.

## How the language is chosen

`SetLocale`: the signed-in person's choice (`users.locale`), then the
`locale` cookie, then the browser's languages, then English. People switch in
the account menu, which posts to `/locale`.

The MCP tool descriptions stay in English.
