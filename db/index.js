// Database connection, plus a setup step that is safe to run every time.
// It creates whatever is missing and never drops or empties a table, so it
// works on a new database and on one made for the first version of the app.
const mysql = require("mysql2/promise");

const DB_NAME = process.env.DB_NAME || "paint_the_town_green";
const connection = {
  host: process.env.DB_HOST || "localhost",
  port: Number(process.env.DB_PORT) || 3306,
  user: process.env.DB_USER || "root",
  password: process.env.DB_PASSWORD || "",
};

const pool = mysql.createPool({
  ...connection,
  database: DB_NAME,
  charset: "utf8mb4",
  timezone: "Z",
  // Return DATE columns as "2026-12-30". As JS dates they can slip by a day.
  dateStrings: ["DATE"],
});
pool.on("connection", (c) => c.query("SET time_zone = '+00:00'"));

async function columns(table) {
  const [rows] = await pool.query(`SHOW COLUMNS FROM ${table}`);
  return rows;
}

async function findColumn(table, name) {
  const all = await columns(table);
  return all.find((c) => c.Field.toLowerCase() === name.toLowerCase());
}

async function addColumn(table, column, definition) {
  if (await findColumn(table, column)) return;
  await pool.query(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
}

// The app calls every key "id". Older tables may call it "user_id" or
// "tree_id", so rename it. MySQL updates links from other tables by itself.
async function ensureId(table) {
  if (await findColumn(table, "id")) return;
  const keys = (await columns(table)).filter((c) => c.Key === "PRI");
  if (keys.length === 0) {
    await pool.query(
      `ALTER TABLE ${table} ADD COLUMN id INT AUTO_INCREMENT PRIMARY KEY FIRST`
    );
  } else if (keys.length === 1 && /int/i.test(keys[0].Type)) {
    const { Field, Type } = keys[0];
    await pool.query(
      `ALTER TABLE ${table} CHANGE \`${Field}\` id ${Type} NOT NULL AUTO_INCREMENT`
    );
    console.log(`Database: renamed ${table}.${Field} to id.`);
  } else {
    throw await layoutError(table, "id");
  }
}

async function layoutError(table, missing) {
  const found = (await columns(table)).map((c) => `${c.Field} (${c.Type})`);
  const err = new Error(
    `Your existing ${table} table has no "${missing}" column.\n` +
      `It has: ${found.join(", ")}.\n` +
      "To start with a new, empty database instead, change DB_NAME in .env " +
      "to paint_the_town_green_v2. Your old data stays where it is."
  );
  err.code = "OLD_LAYOUT";
  return err;
}

async function requireColumns(table, names) {
  for (const name of names)
    if (!(await findColumn(table, name))) throw await layoutError(table, name);
}

async function addUnique(table, column) {
  const [rows] = await pool.query(`SHOW INDEX FROM ${table}`);
  const unique = rows.filter((r) => Number(r.Non_unique) === 0);
  const alreadyThere = unique.some(
    (r) =>
      r.Column_name?.toLowerCase() === column &&
      unique.filter((other) => other.Key_name === r.Key_name).length === 1
  );
  if (alreadyThere) return;
  try {
    await pool.query(
      `ALTER TABLE ${table} ADD UNIQUE INDEX uniq_${column} (${column})`
    );
  } catch (err) {
    if (err.code !== "ER_DUP_ENTRY") throw err;
    console.warn(
      `Warning: ${table} has rows that share the same ${column}. ` +
        "Remove the duplicates, then restart to enforce uniqueness."
    );
  }
}

async function setup() {
  const c = await mysql.createConnection(connection);
  await c.query(
    `CREATE DATABASE IF NOT EXISTS \`${DB_NAME}\` CHARACTER SET utf8mb4`
  );
  await c.end();

  await pool.query(`CREATE TABLE IF NOT EXISTS Users (
    id INT AUTO_INCREMENT PRIMARY KEY,
    username VARCHAR(50) NOT NULL,
    email VARCHAR(190) NOT NULL,
    password_hash VARCHAR(255) NOT NULL,
    uploads INT NOT NULL DEFAULT 0,
    total_points INT NOT NULL DEFAULT 0
  )`);
  await pool.query(`CREATE TABLE IF NOT EXISTS Trees_Planted (
    id INT AUTO_INCREMENT PRIMARY KEY,
    user_id INT NOT NULL,
    tree_type VARCHAR(100) NOT NULL,
    location VARCHAR(255) NOT NULL,
    date_planted DATE NOT NULL,
    proof_url VARCHAR(255) NOT NULL,
    likes INT NOT NULL DEFAULT 0,
    INDEX (user_id)
  )`);
  await pool.query(`CREATE TABLE IF NOT EXISTS Points_Transactions (
    id INT AUTO_INCREMENT PRIMARY KEY,
    user_id INT NOT NULL,
    points INT NOT NULL,
    reason VARCHAR(255) NOT NULL,
    INDEX (user_id)
  )`);

  // Bring a first-version database up to date.
  await ensureId("Users");
  await ensureId("Trees_Planted");
  await requireColumns("Users", ["username", "email", "password_hash"]);
  await requireColumns("Trees_Planted", ["user_id", "tree_type", "location", "date_planted"]);
  await requireColumns("Points_Transactions", ["user_id", "points", "reason"]);
  await addColumn("Users", "uploads", "INT NOT NULL DEFAULT 0");
  await addColumn("Users", "total_points", "INT NOT NULL DEFAULT 0");
  await addColumn("Trees_Planted", "proof_url", "VARCHAR(255) NULL");
  await addColumn("Trees_Planted", "likes", "INT NOT NULL DEFAULT 0");
  await addColumn("Trees_Planted", "latitude", "DECIMAL(8,5) NULL");
  await addColumn("Trees_Planted", "longitude", "DECIMAL(8,5) NULL");
  await addColumn("Trees_Planted", "photo_hash", "CHAR(64) NULL");
  await addUnique("Users", "email");
  await addUnique("Users", "username");
  await addColumn("Trees_Planted", "submission_id", "CHAR(32) NULL");
  await addUnique("Trees_Planted", "photo_hash");
  await addUnique("Trees_Planted", "submission_id");

  // Foreign keys must match the type of the id they point at.
  const { Type: userId } = await findColumn("Users", "id");
  const { Type: treeId } = await findColumn("Trees_Planted", "id");

  await pool.query(`CREATE TABLE IF NOT EXISTS Sessions (
    token_hash CHAR(64) PRIMARY KEY,
    user_id ${userId} NOT NULL,
    expires_at DATETIME NOT NULL,
    FOREIGN KEY (user_id) REFERENCES Users(id) ON DELETE CASCADE
  )`);
  // One row per person per tree, so nobody can like a tree twice.
  await pool.query(`CREATE TABLE IF NOT EXISTS Tree_Likes (
    tree_id ${treeId} NOT NULL,
    user_id ${userId} NOT NULL,
    PRIMARY KEY (tree_id, user_id),
    FOREIGN KEY (tree_id) REFERENCES Trees_Planted(id) ON DELETE CASCADE,
    FOREIGN KEY (user_id) REFERENCES Users(id) ON DELETE CASCADE
  )`);
  await pool.query(`CREATE TABLE IF NOT EXISTS Tree_Comments (
    id INT AUTO_INCREMENT PRIMARY KEY,
    tree_id ${treeId} NOT NULL,
    user_id ${userId} NOT NULL,
    body VARCHAR(500) NOT NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (tree_id) REFERENCES Trees_Planted(id) ON DELETE CASCADE,
    FOREIGN KEY (user_id) REFERENCES Users(id) ON DELETE CASCADE
  ) CHARACTER SET utf8mb4`);
  await pool.query("DELETE FROM Sessions WHERE expires_at < UTC_TIMESTAMP()");
}

module.exports = { pool, setup };