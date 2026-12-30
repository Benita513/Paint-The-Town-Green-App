# Paint the Town Green

A community tree-planting game. People log each tree they plant with a photo,
earn points, and together paint a street green, building by building.

Built with Node.js, Express, MySQL and plain JavaScript.

## Run it

You need Node.js 20 or newer, and MySQL running.

1. Install the packages: `npm install`
2. Copy `.env.example` to `.env` and put your MySQL password in `DB_PASSWORD`.
3. Start it: `npm start`
4. Open http://localhost:3003

The database and tables are created on the first start. If you already have a
database from the first version, the missing columns and tables are added and
your existing data is kept. Back it up first anyway, and keep your old
`uploads` folder, because that is where the photos are.

`npm run dev` restarts the server whenever you save a file.
`npm test` runs the automated tests against a separate test database.

## Where things are

| File | What it does |
| --- | --- |
| `server.js` | Accounts, sessions, trees, likes, comments |
| `db/index.js` | Database connection and table setup |
| `public/index.html`, `app.js` | The dashboard |
| `public/login.html`, `register.html`, `auth.js` | Logging in and signing up |
| `public/queue.js` | Trees waiting to be sent from the phone |
| `public/sw.js`, `pwa.js`, `manifest.webmanifest` | Offline use and installing |
| `public/town.js` | Draws the street |
| `public/styles.css` | All styling |
| `test/api.test.js` | Automated tests |

## On a phone

The site is also an installable app (a PWA). Over HTTPS, open it and tap
**Install app**. On an iPhone, use Share, then "Add to Home Screen".

Trees logged without a connection are kept on the phone and sent later. On
Android this can happen with the app closed. On iPhone, open the app once
there is a signal.

To try it over HTTPS from your own computer, install `cloudflared`, start the
app, then run `cloudflared tunnel --url http://localhost:3003` and open the
address it prints on your phone. Anyone with that address can reach the app
until you stop the command.

## Passwords

Real passwords belong only in `.env`, which git ignores. Before each commit,
run `git status` and make sure `.env` is not listed.

## Putting it online

Serve it over HTTPS and set `NODE_ENV=production`. With that setting, login
cookies are sent only over HTTPS. The live camera and exact position also need
HTTPS (or localhost); choosing a photo works everywhere.

The server expects to sit behind one reverse proxy, as on most hosts. Keep the
`uploads` folder on permanent storage, since some hosts wipe files on restart.

## Known limits

- Points are awarded as soon as a tree is logged. Nobody checks the photo.
- There is no "forgot password" or email confirmation yet.
