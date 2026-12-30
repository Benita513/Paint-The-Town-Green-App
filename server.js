const path = require("path");
const fs = require("fs/promises");
const crypto = require("crypto");
require("dotenv").config({ path: path.join(__dirname, ".env"), quiet: true });
const express = require("express");
const helmet = require("helmet");
const { rateLimit } = require("express-rate-limit");
const bcrypt = require("bcrypt");
const multer = require("multer");
const { pool, setup } = require("./db");

const PORT = Number(process.env.PORT) || 3003;
const PRODUCTION = process.env.NODE_ENV === "production";
const UPLOAD_DIR = path.join(__dirname, "uploads");
const POINTS_PER_TREE = 100;
const SESSION_DAYS = 14;
const FEED_PAGE = 9;

const app = express();
if (PRODUCTION) app.set("trust proxy", 1);
app.use(
  helmet({
    contentSecurityPolicy: {
      directives: {
        "img-src": ["'self'", "blob:", "data:"],
        // The default would force https and break http://localhost and LAN use.
        "upgrade-insecure-requests": null,
      },
    },
  })
);
app.use(express.json({ limit: "20kb" }));
app.use(express.static(path.join(__dirname, "public")));
app.use("/uploads", express.static(UPLOAD_DIR, { maxAge: "7d" }));

// An error whose message is safe to show to the person using the app.
class UserError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const text = (value) => (typeof value === "string" ? value.trim() : "");

function idParam(req) {
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id < 1)
    throw new UserError(404, "That tree could not be found.");
  return id;
}

// ---------------------------------------------------------------- sessions
// The browser holds a random token in a cookie that page scripts cannot read.
// The database stores only its hash.
const sha256 = (data) => crypto.createHash("sha256").update(data).digest("hex");
const cookieOptions = {
  httpOnly: true,
  sameSite: "lax",
  secure: PRODUCTION,
  path: "/",
};

function sessionToken(req) {
  const match = /(?:^|;\s*)session=([a-f0-9]{64})/.exec(
    req.headers.cookie || ""
  );
  return match && match[1];
}

async function startSession(res, userId) {
  const token = crypto.randomBytes(32).toString("hex");
  const maxAge = SESSION_DAYS * 24 * 60 * 60 * 1000;
  await pool.query(
    "INSERT INTO Sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)",
    [sha256(token), userId, new Date(Date.now() + maxAge)]
  );
  res.cookie("session", token, { ...cookieOptions, maxAge });
}

async function requireUser(req, res, next) {
  const token = sessionToken(req);
  if (token) {
    const [rows] = await pool.query(
      `SELECT u.id, u.username FROM Sessions s JOIN Users u ON u.id = s.user_id
       WHERE s.token_hash = ? AND s.expires_at > UTC_TIMESTAMP()`,
      [sha256(token)]
    );
    req.user = rows[0];
  }
  if (!req.user) throw new UserError(401, "Please log in to continue.");
  next();
}

// ----------------------------------------------------------------- accounts
const authLimit = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 20,
  skipSuccessfulRequests: true, // only failed attempts count
  standardHeaders: true,
  legacyHeaders: false,
  message: { message: "Too many attempts. Wait 15 minutes, then try again." },
});

app.post("/api/register", authLimit, async (req, res) => {
  const username = text(req.body?.username);
  const email = text(req.body?.email).toLowerCase();
  const password = req.body?.password;

  if (!/^[\p{L}\p{N}_.-]{3,30}$/u.test(username))
    throw new UserError(
      400,
      "Username must be 3 to 30 letters or numbers, with no spaces."
    );
  if (email.length > 100 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))
    throw new UserError(400, "Enter a valid email address.");
  // bcrypt ignores everything after 72 bytes, so longer ones are refused.
  if (
    typeof password !== "string" ||
    password.length < 8 ||
    Buffer.byteLength(password) > 72
  )
    throw new UserError(400, "Password must be 8 to 72 characters.");

  const [existing] = await pool.query(
    "SELECT id FROM Users WHERE email = ? OR username = ?",
    [email, username]
  );
  const taken = "That email or username is already taken.";
  if (existing.length) throw new UserError(409, taken);

  const hash = await bcrypt.hash(password, 12);
  let result;
  try {
    [result] = await pool.query(
      "INSERT INTO Users (username, email, password_hash, uploads, total_points) VALUES (?, ?, ?, 0, 0)",
      [username, email, hash]
    );
  } catch (err) {
    if (err.code === "ER_DUP_ENTRY") throw new UserError(409, taken);
    throw err;
  }
  await startSession(res, result.insertId);
  res.status(201).json({ username });
});

app.post("/api/login", authLimit, async (req, res) => {
  const email = text(req.body?.email);
  const password = req.body?.password;
  if (!email || typeof password !== "string" || !password)
    throw new UserError(400, "Enter your email and password.");

  const [[user]] = await pool.query(
    "SELECT id, username, password_hash FROM Users WHERE email = ?",
    [email]
  );
  if (!user || !(await bcrypt.compare(password, user.password_hash)))
    throw new UserError(401, "Email or password is incorrect.");
  await startSession(res, user.id);
  res.json({ username: user.username });
});

app.post("/api/logout", async (req, res) => {
  const token = sessionToken(req);
  if (token)
    await pool.query("DELETE FROM Sessions WHERE token_hash = ?", [
      sha256(token),
    ]);
  res.clearCookie("session", cookieOptions);
  res.status(204).end();
});

// ---------------------------------------------------------------- dashboard
app.get("/api/dashboard", requireUser, async (req, res) => {
  const me = req.user.id;
  const [[[mine]], [[community]], [leaders], [monthly]] = await Promise.all([
    pool.query(
      `SELECT u.total_points AS points,
              (SELECT COUNT(*) FROM Trees_Planted WHERE user_id = u.id) AS trees,
              (SELECT COUNT(*) + 1 FROM Users o WHERE o.total_points > u.total_points) AS place
       FROM Users u WHERE u.id = ?`,
      [me]
    ),
    pool.query(
      `SELECT COUNT(*) AS trees, COUNT(DISTINCT t.user_id) AS planters
       FROM Trees_Planted t JOIN Users u ON u.id = t.user_id`
    ),
    pool.query(
      `SELECT u.id, u.username, u.total_points AS points,
              (SELECT COUNT(*) FROM Trees_Planted WHERE user_id = u.id) AS trees,
              (SELECT COUNT(*) + 1 FROM Users o WHERE o.total_points > u.total_points) AS place
       FROM Users u WHERE u.total_points > 0
       ORDER BY u.total_points DESC, u.id LIMIT 10`
    ),
    pool.query(
      `SELECT DATE_FORMAT(date_planted, '%Y-%m') AS month,
              COUNT(*) AS everyone, CAST(SUM(user_id = ?) AS SIGNED) AS you
       FROM Trees_Planted
       WHERE user_id IN (SELECT id FROM Users) AND date_planted >= DATE_SUB(UTC_DATE(), INTERVAL 7 MONTH)
       GROUP BY month`,
      [me]
    ),
  ]);

  res.json({
    pointsPerTree: POINTS_PER_TREE,
    me: { username: req.user.username, ...mine },
    community,
    leaderboard: leaders.map(({ id, ...row }) => ({ ...row, isMe: id === me })),
    monthly: monthly.map((m) => ({ ...m, you: Number(m.you) })),
  });
});

// -------------------------------------------------------------------- trees
app.get("/api/trees", requireUser, async (req, res) => {
  const before = Number(req.query.before) || Number.MAX_SAFE_INTEGER;
  const params = [req.user.id, before];
  let mine = "";
  if (req.query.show === "mine") {
    mine = "AND t.user_id = ?";
    params.push(req.user.id);
  }
  // Exact coordinates stay private. The feed shows only the place name.
  const [rows] = await pool.query(
    `SELECT t.id, u.username, t.tree_type, t.location, t.date_planted,
            t.proof_url AS photo_url,
            COALESCE(t.likes, 0) + (SELECT COUNT(*) FROM Tree_Likes WHERE tree_id = t.id) AS likes,
            EXISTS (SELECT 1 FROM Tree_Likes WHERE tree_id = t.id AND user_id = ?) AS liked,
            (SELECT COUNT(*) FROM Tree_Comments WHERE tree_id = t.id) AS comments
     FROM Trees_Planted t JOIN Users u ON u.id = t.user_id
     WHERE t.id < ? ${mine}
     ORDER BY t.id DESC LIMIT ${FEED_PAGE + 1}`,
    params
  );
  res.json({
    trees: rows.slice(0, FEED_PAGE).map((t) => ({ ...t, liked: !!t.liked })),
    hasMore: rows.length > FEED_PAGE,
  });
});

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 8 * 1024 * 1024, files: 1, fields: 10 },
});

// Decide the type from the file's own bytes. Names and headers can lie.
function imageExtension(buffer) {
  if (buffer.subarray(0, 3).toString("hex") === "ffd8ff") return ".jpg";
  if (buffer.subarray(0, 8).toString("hex") === "89504e470d0a1a0a")
    return ".png";
  if (
    buffer.toString("latin1", 0, 4) === "RIFF" &&
    buffer.toString("latin1", 8, 12) === "WEBP"
  )
    return ".webp";
  return null;
}

function plantedDate(value) {
  const parsed = new Date(`${value}T00:00:00Z`);
  const real =
    /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    !Number.isNaN(parsed.getTime()) &&
    parsed.toISOString().startsWith(value);
  if (!real || value < "2000-01-01")
    throw new UserError(400, "Enter the date the tree was planted.");
  // "Today" is reached first in UTC+14, so allow for that.
  const latest = new Date(Date.now() + 14 * 3600 * 1000).toISOString();
  if (value > latest.slice(0, 10))
    throw new UserError(400, "The planting date can't be in the future.");
  return value;
}

function coordinates(body) {
  if (!text(body.latitude) || !text(body.longitude)) return [null, null];
  const lat = Number(body.latitude);
  const lng = Number(body.longitude);
  const valid = Math.abs(lat) <= 90 && Math.abs(lng) <= 180;
  return valid ? [lat, lng] : [null, null];
}

app.post(
  "/api/trees",
  requireUser,
  upload.single("photo"),
  async (req, res) => {
    const body = req.body || {};
    // A tree saved offline names its planter. If someone else has logged in on
    // that phone since, refuse it, so the points can't go to the wrong person.
    const planter = text(body.planter);
    if (planter && planter !== req.user.username)
      throw new UserError(403, `Log in as ${planter} to send this tree.`);

    // The phone may resend a tree whose reply was lost. Answer as before.
    const submissionId = /^[a-f0-9]{32}$/.test(body.submission_id)
      ? body.submission_id
      : null;
    const alreadySaved = async () => {
      if (!submissionId) return null;
      const [[tree]] = await pool.query(
        "SELECT id FROM Trees_Planted WHERE submission_id = ? AND user_id = ?",
        [submissionId, req.user.id]
      );
      return tree && { id: tree.id, points: POINTS_PER_TREE };
    };
    const saved = await alreadySaved();
    if (saved) return res.json(saved);

    const treeType = text(body.tree_type);
    const location = text(body.location);
    if (!treeType || treeType.length > 100)
      throw new UserError(400, "Enter the type of tree.");
    if (!location || location.length > 255)
      throw new UserError(400, "Enter where the tree was planted.");
    const date = plantedDate(text(body.date_planted));
    const [lat, lng] = coordinates(body);
    if (!req.file) throw new UserError(400, "Add a photo of the tree.");
    const extension = imageExtension(req.file.buffer);
    if (!extension)
      throw new UserError(400, "The photo must be a JPG, PNG or WebP image.");

    const filename = crypto.randomUUID() + extension;
    const file = path.join(UPLOAD_DIR, filename);
    await fs.writeFile(file, req.file.buffer);

    // The tree, the points record and the total are saved together or not at all.
    // The planter always comes from the session, never from the form.
    const db = await pool.getConnection();
    try {
      await db.beginTransaction();
      const [tree] = await db.query(
        `INSERT INTO Trees_Planted
           (user_id, tree_type, location, date_planted, proof_url, likes, latitude, longitude, photo_hash, submission_id)
         VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?, ?)`,
        [
          req.user.id,
          treeType,
          location,
          date,
          `/uploads/${filename}`,
          lat,
          lng,
          sha256(req.file.buffer),
          submissionId,
        ]
      );
      await db.query(
        "INSERT INTO Points_Transactions (user_id, points, reason) VALUES (?, ?, ?)",
        [req.user.id, POINTS_PER_TREE, "Tree planted"]
      );
      await db.query(
        "UPDATE Users SET total_points = total_points + ?, uploads = uploads + 1 WHERE id = ?",
        [POINTS_PER_TREE, req.user.id]
      );
      await db.commit();
      res.status(201).json({ id: tree.insertId, points: POINTS_PER_TREE });
    } catch (err) {
      await db.rollback();
      await fs.rm(file, { force: true });
      if (err.code === "ER_DUP_ENTRY") {
        const saved = await alreadySaved(); // two copies arrived at once
        if (saved) return res.json(saved);
        throw new UserError(
          409,
          "This photo has already been used. Take a new one."
        );
      }
      throw err;
    } finally {
      db.release();
    }
  }
);

async function treeExists(id) {
  const [rows] = await pool.query("SELECT 1 FROM Trees_Planted WHERE id = ?", [
    id,
  ]);
  if (!rows.length) throw new UserError(404, "That tree could not be found.");
}

app
  .route("/api/trees/:id/like")
  .all(requireUser)
  .put(async (req, res) => {
    const id = idParam(req);
    await treeExists(id);
    await pool.query(
      "INSERT IGNORE INTO Tree_Likes (tree_id, user_id) VALUES (?, ?)",
      [id, req.user.id]
    );
    res.status(204).end();
  })
  .delete(async (req, res) => {
    await pool.query(
      "DELETE FROM Tree_Likes WHERE tree_id = ? AND user_id = ?",
      [idParam(req), req.user.id]
    );
    res.status(204).end();
  });

app
  .route("/api/trees/:id/comments")
  .all(requireUser)
  .get(async (req, res) => {
    const [comments] = await pool.query(
      `SELECT c.id, u.username, c.body, c.created_at
       FROM Tree_Comments c JOIN Users u ON u.id = c.user_id
       WHERE c.tree_id = ? ORDER BY c.id LIMIT 100`,
      [idParam(req)]
    );
    res.json({ comments });
  })
  .post(async (req, res) => {
    const id = idParam(req);
    const body = text(req.body?.body);
    if (!body || body.length > 500)
      throw new UserError(400, "Write a comment of up to 500 characters.");
    await treeExists(id);
    await pool.query(
      "INSERT INTO Tree_Comments (tree_id, user_id, body) VALUES (?, ?, ?)",
      [id, req.user.id, body]
    );
    res.status(201).json({ ok: true });
  });

// ------------------------------------------------------------------- errors
app.use("/api", (req, res) => res.status(404).json({ message: "Not found." }));

app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  if (err instanceof multer.MulterError)
    err = new UserError(
      400,
      err.code === "LIMIT_FILE_SIZE"
        ? "The photo is larger than 8 MB. Choose a smaller one."
        : "The photo could not be read. Try another one."
    );
  if (err.type === "entity.parse.failed")
    err = new UserError(400, "The request could not be read.");
  if (err instanceof UserError)
    return res.status(err.status).json({ message: err.message });
  console.error(err);
  res
    .status(500)
    .json({ message: "Something went wrong on the server. Try again." });
});

async function start(port = PORT) {
  await fs.mkdir(UPLOAD_DIR, { recursive: true });
  await setup();
  return new Promise((resolve, reject) => {
    const server = app.listen(port, (err) =>
      err ? reject(err) : resolve(server)
    );
  });
}

if (require.main === module) {
  start()
    .then(() => console.log(`Server running on http://localhost:${PORT}`))
    .catch((err) => {
      const hints = {
        ECONNREFUSED: "MySQL is not running, or DB_HOST / DB_PORT is wrong.",
        ER_ACCESS_DENIED_ERROR:
          "MySQL refused the login. Check DB_USER and DB_PASSWORD in .env.",
        EADDRINUSE: `Port ${PORT} is in use. Change PORT in .env.`,
      };
      console.error(`Could not start. ${hints[err.code] || ""}`);
      if (!hints[err.code]) console.error(err);
      process.exit(1);
    });
}

module.exports = { start };
