// Run with "npm test". Uses its own database (paint_the_town_green_test),
// so your real data is never touched.
const path = require("node:path");
require("dotenv").config({ path: path.join(__dirname, "../.env"), quiet: true });
process.env.DB_NAME = "paint_the_town_green_test";

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const { start } = require("../server");
const { pool } = require("../db");

let base, server;
const JPEG = (n) =>
  new Blob([Buffer.concat([Buffer.from("ffd8ffe0", "hex"), Buffer.from(`photo ${n}`)])]);

async function call(method, url, { cookie, json, form } = {}) {
  const res = await fetch(base + url, {
    method,
    headers: {
      ...(cookie && { cookie }),
      ...(json && { "content-type": "application/json" }),
    },
    body: json ? JSON.stringify(json) : form,
  });
  const raw = await res.text();
  return {
    status: res.status,
    body: raw ? JSON.parse(raw) : null,
    cookie: res.headers.get("set-cookie")?.split(";")[0],
  };
}
function treeForm(photo, extra = {}) {
  const form = new FormData();
  const fields = { tree_type: "Mango", location: "Limuru", date_planted: "2026-01-15", ...extra };
  for (const [k, v] of Object.entries(fields)) form.set(k, v);
  if (photo) form.set("photo", photo, "tree.jpg");
  return form;
}
const join = async (username) =>
  (await call("POST", "/api/register", {
    json: { username, email: `${username}@example.com`, password: "a-good-password" },
  })).cookie;

let amina, brian;
before(async () => {
  server = await start(0);
  base = `http://localhost:${server.address().port}`;
  for (const t of ["Tree_Comments", "Tree_Likes", "Sessions", "Points_Transactions", "Trees_Planted", "Users"])
    await pool.query(`DELETE FROM ${t}`);
  amina = await join("amina");
  brian = await join("brian");
});
after(async () => {
  const [rows] = await pool.query("SELECT proof_url FROM Trees_Planted");
  for (const r of rows) await fs.rm(path.join(__dirname, "..", r.proof_url), { force: true });
  server.closeAllConnections();
  server.close();
  await pool.end();
});

test("accounts: duplicates, weak passwords and wrong passwords are refused", async () => {
  const again = { username: "amina", email: "amina@example.com", password: "a-good-password" };
  assert.equal((await call("POST", "/api/register", { json: again })).status, 409);
  assert.equal((await call("POST", "/api/register", { json: { username: "zed", email: "z@example.com", password: "p" } })).status, 400);
  assert.equal((await call("POST", "/api/login", { json: { email: again.email, password: "wrong" } })).status, 401);
  assert.equal((await call("POST", "/api/login", { json: { email: again.email, password: again.password } })).status, 200);
});

test("nothing works without logging in", async () => {
  assert.equal((await call("GET", "/api/dashboard")).status, 401);
  assert.equal((await call("GET", "/api/trees")).status, 401);
  assert.equal((await call("POST", "/api/trees", { form: treeForm(JPEG(0)) })).status, 401);
  assert.equal((await call("PUT", "/api/trees/1/like")).status, 401);
});

test("points go to the person logged in, whatever the form says", async () => {
  const [[a]] = await pool.query("SELECT id FROM Users WHERE username = 'amina'");
  const res = await call("POST", "/api/trees", { cookie: brian, form: treeForm(JPEG(1), { user_id: a.id }) });
  assert.equal(res.status, 201);
  assert.equal((await call("GET", "/api/dashboard", { cookie: brian })).body.me.points, 100);
  assert.equal((await call("GET", "/api/dashboard", { cookie: amina })).body.me.points, 0);
});

test("bad submissions are refused and earn nothing", async () => {
  const send = (photo, extra) => call("POST", "/api/trees", { cookie: brian, form: treeForm(photo, extra) });
  assert.equal((await send(null)).status, 400);
  assert.equal((await send(new Blob(["<script>alert(1)</script>"]))).status, 400);
  assert.equal((await send(JPEG(2), { date_planted: "2099-01-01" })).status, 400);
  assert.equal((await send(JPEG(2), { date_planted: "2026-02-31" })).status, 400);
  assert.equal((await send(JPEG(1))).status, 409, "same photo twice");
  assert.equal((await send(new Blob([Buffer.alloc(9 * 1024 * 1024)]))).status, 400, "too large");
  assert.equal((await call("GET", "/api/dashboard", { cookie: brian })).body.me.points, 100);
});

test("a tree resent after a lost reply counts once, and only for its planter", async () => {
  const id = "ab".repeat(16);
  const send = (cookie) =>
    call("POST", "/api/trees", { cookie, form: treeForm(JPEG(50), { submission_id: id, planter: "carol" }) });
  const carol = await join("carol");
  assert.equal((await send(brian)).status, 403);
  // The same tree from the page and the background worker at the same moment.
  const replies = await Promise.all([send(carol), send(carol)]);
  assert.deepEqual(replies.map((r) => r.body.points), [100, 100]);
  assert.equal(replies[0].body.id, replies[1].body.id);
  assert.equal((await send(carol)).status, 200);
  assert.equal((await call("GET", "/api/dashboard", { cookie: carol })).body.me.points, 100);
});

test("one like per person, and it can be undone", async () => {
  const feed = async () => (await call("GET", "/api/trees", { cookie: amina })).body.trees[0];
  const { id } = await feed();
  await call("PUT", `/api/trees/${id}/like`, { cookie: amina });
  await call("PUT", `/api/trees/${id}/like`, { cookie: amina });
  let tree = await feed();
  assert.equal(tree.likes, 1);
  assert.equal(tree.liked, true);
  await call("DELETE", `/api/trees/${id}/like`, { cookie: amina });
  assert.equal((await feed()).likes, 0);
  assert.equal((await call("PUT", "/api/trees/999999/like", { cookie: amina })).status, 404);
});

test("comments are saved, and exact coordinates stay private", async () => {
  await call("POST", "/api/trees", { cookie: amina, form: treeForm(JPEG(3), { latitude: "-1.1136", longitude: "36.6420" }) });
  const [tree] = (await call("GET", "/api/trees", { cookie: brian })).body.trees;
  assert.equal(tree.date_planted, "2026-01-15");
  assert.ok(!("latitude" in tree));
  assert.equal((await call("POST", `/api/trees/${tree.id}/comments`, { cookie: brian, json: { body: "  " } })).status, 400);
  await call("POST", `/api/trees/${tree.id}/comments`, { cookie: brian, json: { body: "Poa sana 🌳" } });
  const { comments } = (await call("GET", `/api/trees/${tree.id}/comments`, { cookie: amina })).body;
  assert.equal(comments[0].body, "Poa sana 🌳");
});

test("logging out ends the session on the server", async () => {
  await call("POST", "/api/logout", { cookie: brian });
  assert.equal((await call("GET", "/api/dashboard", { cookie: brian })).status, 401);
});
