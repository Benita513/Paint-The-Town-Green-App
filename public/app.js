const $ = (id) => document.getElementById(id);
const nf = new Intl.NumberFormat("en");
const TOWN_GOALS = [10, 25, 50, 100, 250, 500, 1000, 2500, 5000, 10000];
const LEVELS = [
  [0, "New planter"], [1, "Seedling"], [5, "Sapling"], [10, "Grove keeper"],
  [25, "Forester"], [50, "Forest guardian"], [100, "Town painter"],
];

// Build elements with textContent, never innerHTML, so that nothing another
// person typed can run as code on this page.
function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}

class OfflineError extends Error {}

async function api(url, options) {
  let res;
  try {
    res = await fetch(url, { signal: AbortSignal.timeout(15000), ...options });
  } catch {
    throw new OfflineError("Can't reach the server. Check your connection.");
  }
  if (res.status === 401) {
    location.replace("/login.html");
    return new Promise(() => {}); // the page is leaving
  }
  const data = res.status === 204 ? null : await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.message || "Something went wrong. Try again.");
  return data;
}

const postJson = (url, body) =>
  api(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

const plural = (n, word) => `${nf.format(n)} ${word}${n === 1 ? "" : "s"}`;

let toastTimer;
function toast(message) {
  $("toast").textContent = message;
  $("toast").classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $("toast").classList.remove("show"), 5000);
}

// ---------------------------------------------------------------- dashboard
let dashboard;
let series = "you";
let townWidth = 0;

const townGoal = (trees) =>
  TOWN_GOALS.find((goal) => goal > trees) ||
  (Math.floor(trees / 10000) + 1) * 10000;

function renderTown() {
  townWidth = $("town").clientWidth;
  const { trees } = dashboard.community;
  drawTown($("town"), trees / townGoal(trees));
}

function renderDashboard() {
  const { me, community, leaderboard } = dashboard;
  const goal = townGoal(community.trees);

  $("username").textContent = me.username;
  $("headline").textContent = `${plural(goal - community.trees, "more tree")} to paint the whole town green`;
  $("subline").textContent = community.trees
    ? `${plural(community.trees, "tree")} logged by ${community.planters === 1 ? "one person" : `${nf.format(community.planters)} people`} so far.`
    : "Every tree you log paints part of the street.";
  renderTown();

  $("myTrees").textContent = nf.format(me.trees);
  $("myPoints").textContent = nf.format(me.points);
  $("myPlace").textContent = me.points ? nf.format(me.place) : "–";

  const index = LEVELS.findLastIndex(([min]) => me.trees >= min);
  const [, name] = LEVELS[index];
  const next = LEVELS[index + 1];
  $("levelName").textContent = name;
  $("levelNext").textContent = next
    ? `${plural(next[0] - me.trees, "more tree")} to reach ${next[1]}`
    : "The highest level";
  const meter = $("levelMeter");
  const share = next ? me.trees / next[0] : 1;
  meter.setAttribute("aria-valuemax", next ? next[0] : me.trees);
  meter.setAttribute("aria-valuenow", me.trees);
  meter.firstElementChild.style.width = `${share * 100}%`;

  const rows = [...leaderboard];
  if (me.points && !rows.some((r) => r.isMe)) rows.push({ ...me, isMe: true });
  $("leaderboard").hidden = !rows.length;
  $("leaderboardEmpty").hidden = !!rows.length;
  $("leaderboard").tBodies[0].replaceChildren(
    ...rows.map((r) =>
      el("tr", { className: r.isMe ? "me" : "" },
        el("td", { textContent: nf.format(r.place) }),
        el("td", { className: "name", textContent: r.isMe ? `${r.username} (you)` : r.username }),
        el("td", { className: "num", textContent: nf.format(r.trees) }),
        el("td", { className: "num", textContent: nf.format(r.points) })
      )
    )
  );
  renderChart();
}

function lastMonths(count) {
  const now = new Date();
  return Array.from({ length: count }, (_, i) => {
    const d = new Date(now.getFullYear(), now.getMonth() - count + 1 + i, 1);
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
    const found = dashboard.monthly.find((m) => m.month === key);
    return {
      short: d.toLocaleDateString("en", { month: "short" }),
      long: d.toLocaleDateString("en", { month: "long", year: "numeric" }),
      you: found?.you || 0,
      everyone: found?.everyone || 0,
    };
  });
}

function renderChart() {
  const months = lastMonths(6);
  const max = Math.max(1, ...months.map((m) => m[series]));
  // Only six bars, so each carries its own value and no axis is needed.
  $("chart").replaceChildren(
    ...months.map((m) => {
      const bar = el("div", { className: "chart-bar" });
      bar.style.height = `${(m[series] / max) * 120}px`;
      const col = el("div", { className: "chart-col", title: `${m.long}: ${plural(m[series], "tree")}` },
        el("span", { className: "chart-value", textContent: nf.format(m[series]) }),
        bar,
        el("span", { className: "chart-month", textContent: m.short })
      );
      return col;
    })
  );
  $("chartTable").tBodies[0].replaceChildren(
    ...months.map((m) =>
      el("tr", {},
        el("td", { textContent: m.long }),
        el("td", { className: "num", textContent: nf.format(m.you) }),
        el("td", { className: "num", textContent: nf.format(m.everyone) })
      )
    )
  );
}

async function loadDashboard() {
  try {
    dashboard = await api("/api/dashboard");
    localStorage.setItem("lastDashboard", JSON.stringify(dashboard));
    $("offlineNote").hidden = true;
  } catch (err) {
    const saved = localStorage.getItem("lastDashboard");
    if (!(err instanceof OfflineError) || !saved) throw err;
    dashboard = JSON.parse(saved);
    $("offlineNote").hidden = false;
  }
  renderDashboard();
}

// --------------------------------------------------------------------- feed
let show = "all";
let lastId = null;
let feedRequest = 0;

function formatDate(value) {
  const [y, m, d] = value.split("-").map(Number);
  return new Date(y, m - 1, d).toLocaleDateString("en-GB", {
    day: "numeric", month: "short", year: "numeric",
  });
}

function commentsPanel(tree, countButton) {
  const list = el("ul");
  const input = el("input", { maxLength: 500, required: true, placeholder: "Write a comment" });
  input.setAttribute("aria-label", "Write a comment");
  const send = el("button", { className: "secondary", textContent: "Post" });
  const form = el("form", {}, input, send);
  const panel = el("div", { className: "comments", hidden: true }, list, form);

  async function load() {
    const { comments } = await api(`/api/trees/${tree.id}/comments`);
    list.replaceChildren(
      ...comments.map((c) => el("li", {}, el("strong", { textContent: c.username }), ` ${c.body}`))
    );
    tree.comments = comments.length;
    countButton.textContent = plural(tree.comments, "comment");
  }
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    send.disabled = true;
    try {
      await postJson(`/api/trees/${tree.id}/comments`, { body: input.value });
      input.value = "";
      await load();
    } catch (err) {
      toast(err.message);
    }
    send.disabled = false;
  });
  countButton.addEventListener("click", async () => {
    panel.hidden = !panel.hidden;
    countButton.setAttribute("aria-expanded", String(!panel.hidden));
    if (panel.hidden) return;
    try {
      await load();
    } catch (err) {
      toast(err.message);
    }
  });
  return panel;
}

function treePost(tree) {
  const like = el("button", { type: "button", className: "action" });
  const renderLike = () => {
    like.textContent = `${tree.liked ? "Liked" : "Like"} (${nf.format(tree.likes)})`;
    like.setAttribute("aria-pressed", String(tree.liked));
  };
  renderLike();
  like.addEventListener("click", async () => {
    like.disabled = true;
    try {
      await api(`/api/trees/${tree.id}/like`, { method: tree.liked ? "DELETE" : "PUT" });
      tree.liked = !tree.liked;
      tree.likes += tree.liked ? 1 : -1;
      renderLike();
    } catch (err) {
      toast(err.message);
    }
    like.disabled = false;
  });

  const comment = el("button", { type: "button", className: "action", textContent: plural(tree.comments, "comment") });
  comment.setAttribute("aria-expanded", "false");
  const photo = el("img", { src: tree.photo_url, alt: `${tree.tree_type} planted by ${tree.username}`, loading: "lazy" });
  photo.addEventListener("error", () => photo.replaceWith(el("div", { className: "no-photo", textContent: "Photo missing" })));

  return el("article", { className: "post" },
    photo,
    el("h3", { textContent: tree.tree_type }),
    el("p", { textContent: `${tree.username}, ${tree.location}` }),
    el("p", { className: "hint", textContent: `Planted ${formatDate(tree.date_planted)}` }),
    el("div", { className: "actions" }, like, comment),
    commentsPanel(tree, comment)
  );
}

async function loadFeed({ more = false } = {}) {
  const request = ++feedRequest;
  const query = new URLSearchParams({ show });
  if (more) query.set("before", lastId);
  const { trees, hasMore } = await api(`/api/trees?${query}`);
  if (request !== feedRequest) return; // a newer filter click has replaced this
  const posts = trees.map(treePost);
  if (more) $("feed").append(...posts);
  else $("feed").replaceChildren(...posts);
  if (trees.length) lastId = trees.at(-1).id;
  $("feedEmpty").hidden = more || trees.length > 0;
  $("moreBtn").hidden = !hasMore;
}

// --------------------------------------------------------------- log a tree
let photoBlob = null;
let position = null;
let stream = null;

function today() {
  const d = new Date();
  return new Date(d - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
}

function stopCamera() {
  stream?.getTracks().forEach((track) => track.stop());
  stream = null;
  $("camera").hidden = true;
  $("snapBtn").hidden = true;
  $("cameraBtn").hidden = false;
}

function resetForm() {
  stopCamera();
  $("treeForm").reset();
  URL.revokeObjectURL($("preview").src);
  $("preview").removeAttribute("src");
  $("preview").hidden = true;
  photoBlob = null;
  position = null;
  $("cameraBtn").textContent = "Use camera";
  $("photoNote").textContent = "";
  $("locateNote").textContent = "";
  $("formError").hidden = true;
  $("datePlanted").max = today();
  $("datePlanted").value = today();
}

// Shrinks the photo so it uploads quickly on mobile data. Redrawing it also
// removes hidden details that phones store in the file, such as GPS.
async function setPhoto(source, width, height) {
  const scale = Math.min(1, 1600 / Math.max(width, height));
  const canvas = el("canvas", { width: Math.round(width * scale), height: Math.round(height * scale) });
  canvas.getContext("2d").drawImage(source, 0, 0, canvas.width, canvas.height);
  photoBlob = await new Promise((done) => canvas.toBlob(done, "image/jpeg", 0.85));
  if (!photoBlob) throw new Error("The photo could not be saved.");
  URL.revokeObjectURL($("preview").src);
  $("preview").src = URL.createObjectURL(photoBlob);
  $("preview").hidden = false;
  $("photoNote").textContent = "";
  $("formError").hidden = true;
}

async function openCamera() {
  try {
    const opened = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: "environment", width: { ideal: 1600 } },
    });
    if (!$("treeDialog").open) {
      opened.getTracks().forEach((track) => track.stop());
      return;
    }
    stream = opened;
    $("camera").srcObject = stream;
    $("camera").hidden = false;
    $("preview").hidden = true;
    $("cameraBtn").hidden = true;
    $("snapBtn").hidden = false;
    $("photoNote").textContent = "";
  } catch {
    $("photoNote").textContent = "The camera is blocked or missing. Allow it in your browser, or use “Choose a photo”.";
  }
}

const liveCamera = Boolean(navigator.mediaDevices?.getUserMedia);
$("cameraBtn").addEventListener("click", () => {
  // Browsers allow the live camera only on https or localhost. Elsewhere,
  // this opens the phone's own camera app instead.
  if (liveCamera) openCamera();
  else $("nativeCamera").click();
});

$("snapBtn").addEventListener("click", async () => {
  const video = $("camera");
  if (!video.videoWidth) return;
  try {
    await setPhoto(video, video.videoWidth, video.videoHeight);
    stopCamera();
    $("cameraBtn").textContent = "Retake photo";
  } catch (err) {
    $("photoNote").textContent = err.message;
  }
});

async function photoChosen(event) {
  const [file] = event.target.files;
  event.target.value = "";
  if (!file) return;
  stopCamera();
  try {
    const bitmap = await createImageBitmap(file);
    await setPhoto(bitmap, bitmap.width, bitmap.height);
  } catch {
    $("preview").hidden = !photoBlob;
    $("photoNote").textContent = "That file could not be opened as a photo. Choose a JPG or PNG.";
  }
}
$("fileInput").addEventListener("change", photoChosen);
$("nativeCamera").addEventListener("change", photoChosen);

$("locateBtn").addEventListener("click", () => {
  const note = $("locateNote");
  if (!window.isSecureContext || !navigator.geolocation) {
    note.textContent = "Exact position needs a secure (https) address. The place name is enough.";
    return;
  }
  note.textContent = "Finding your position…";
  navigator.geolocation.getCurrentPosition(
    ({ coords }) => {
      position = coords;
      note.textContent = `Position added, accurate to about ${Math.round(coords.accuracy)} m. Other people can't see it.`;
    },
    () => {
      note.textContent = "Your position could not be found. The place name is enough.";
    },
    { enableHighAccuracy: true, timeout: 15000 }
  );
});

$("treeForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const error = $("formError");
  const fail = (message, field) => {
    error.textContent = message;
    error.hidden = false;
    field?.focus();
  };
  error.hidden = true;
  if (!photoBlob) return fail("Add a photo of the tree.", $("cameraBtn"));
  if (!$("treeType").value.trim()) return fail("Enter the type of tree.", $("treeType"));
  if (!$("location").value.trim()) return fail("Enter where the tree was planted.", $("location"));
  if (!$("datePlanted").value) return fail("Enter the date the tree was planted.", $("datePlanted"));

  if (!dashboard) return fail("Connect to the internet once so the app knows who you are.");

  const fields = {
    tree_type: $("treeType").value.trim(),
    location: $("location").value.trim(),
    date_planted: $("datePlanted").value,
  };
  if (position) {
    fields.latitude = position.latitude;
    fields.longitude = position.longitude;
  }

  $("submitBtn").disabled = true;
  $("submitBtn").textContent = "Logging your tree…";
  try {
    // Saved on the phone first, so a dropped signal or closed app loses nothing.
    const tree = {
      id: treeQueue.newId(),
      planter: dashboard.me.username,
      savedAt: Date.now(),
      fields,
      photo: await photoBlob.arrayBuffer(),
    };
    await treeQueue.put(tree);
    const result = navigator.onLine ? await treeQueue.send(tree) : { status: "offline" };
    if (result.status === "refused") {
      await treeQueue.remove(tree.id);
      return fail(result.message);
    }
    $("treeDialog").close();
    if (result.status === "sent") {
      toast(`Tree logged. You earned ${result.points} points.`);
      await refresh();
      await sendPending();
    } else if (result.status === "login") {
      location.replace("/login.html"); // the tree is saved and goes after login
    } else {
      toast("Tree saved on this device. It will be sent when you're connected.");
      navigator.storage?.persist?.();
      askForBackgroundSend();
      await renderPending();
    }
  } catch {
    fail("This device could not save the tree. Free up some storage, then try again.");
  } finally {
    $("submitBtn").disabled = false;
    $("submitBtn").textContent = "Log this tree";
  }
});

// ---------------------------------------------------------- waiting to send
let sending = false;

async function askForBackgroundSend() {
  try {
    const worker = await navigator.serviceWorker?.ready;
    await worker?.sync?.register("send-trees");
  } catch {
    // Not supported here (iPhone, Firefox). The app sends when it is opened.
  }
}

async function renderPending() {
  const trees = await treeQueue.all();
  const me = dashboard?.me.username;
  const mine = trees.filter((t) => t.planter === me);
  const others = [...new Set(trees.filter((t) => t.planter !== me).map((t) => t.planter))];
  document.querySelectorAll("#pendingList img").forEach((img) => URL.revokeObjectURL(img.src));
  $("pending").hidden = !trees.length;
  $("pendingTitle").textContent = `${plural(mine.length, "tree")} waiting to send`;
  $("sendNowBtn").hidden = !mine.some((t) => !t.error);
  $("pendingOthers").textContent = others.length
    ? `This device also holds trees saved by ${others.join(", ")}. They'll be sent when that person logs in here.`
    : "";
  $("pendingList").replaceChildren(
    ...mine.map((tree) => {
      const remove = el("button", { type: "button", className: "link", textContent: "Remove" });
      remove.addEventListener("click", async () => {
        if (!confirm("Remove this tree? It hasn't been sent, so it will be lost.")) return;
        await treeQueue.remove(tree.id);
        await renderPending();
      });
      return el("li", {},
        el("img", { alt: "", src: URL.createObjectURL(new Blob([tree.photo], { type: "image/jpeg" })) }),
        el("div", {},
          el("strong", { textContent: tree.fields.tree_type }),
          el("p", { textContent: tree.fields.location }),
          el("p", { className: tree.error ? "refused" : "hint", textContent: tree.error || `Planted ${formatDate(tree.fields.date_planted)}` })
        ),
        remove
      );
    })
  );
}

async function sendPending({ announce = false } = {}) {
  if (sending || $("treeDialog").open) return;
  sending = true;
  $("sendNowBtn").disabled = true;
  try {
    const { sent, stopped } = await treeQueue.sendAll();
    if (sent) {
      toast(`${plural(sent, "saved tree")} sent.`);
      await refresh();
    } else if (announce && stopped === "offline") {
      toast("Still no connection. Your trees are safe on this device.");
    } else if (stopped === "login") {
      location.replace("/login.html");
    }
    await renderPending();
  } catch (err) {
    console.error(err);
  } finally {
    sending = false;
    $("sendNowBtn").disabled = false;
  }
}

async function reconnect() {
  await refresh();
  if ($("offlineNote").hidden) await sendPending();
}

$("sendNowBtn").addEventListener("click", () => sendPending({ announce: true }));
window.addEventListener("online", reconnect);
document.addEventListener("visibilitychange", () => {
  if (!document.hidden && !$("offlineNote").hidden) reconnect();
});
navigator.serviceWorker?.addEventListener("message", (event) => {
  if (event.data?.type !== "trees-sent" || !event.data.sent) return;
  toast(`${plural(event.data.sent, "saved tree")} sent.`);
  refresh();
});

// ------------------------------------------------------------------- wiring
function choose(attribute, onChange) {
  const buttons = document.querySelectorAll(`[data-${attribute}]`);
  buttons.forEach((button) =>
    button.addEventListener("click", () => {
      buttons.forEach((b) => b.setAttribute("aria-pressed", String(b === button)));
      onChange(button.dataset[attribute]);
    })
  );
}
choose("series", (value) => {
  series = value;
  if (dashboard) renderChart();
});
choose("show", (value) => {
  show = value;
  loadFeed().catch((err) => toast(err.message));
});

function openForm() {
  resetForm();
  $("treeDialog").showModal();
  // On a phone, go straight to the back camera.
  if (liveCamera && matchMedia("(pointer: coarse)").matches) openCamera();
}
document.querySelectorAll("[data-open-form]").forEach((button) =>
  button.addEventListener("click", openForm)
);
$("closeDialog").addEventListener("click", () => {
  $("treeDialog").close();
  if (dashboard && $("offlineNote").hidden) sendPending();
});
$("treeDialog").addEventListener("close", stopCamera);
$("moreBtn").addEventListener("click", () =>
  loadFeed({ more: true }).catch((err) => toast(err.message))
);
$("logoutBtn").addEventListener("click", async () => {
  try {
    await api("/api/logout", { method: "POST" });
    localStorage.removeItem("lastDashboard");
    location.replace("/login.html");
  } catch (err) {
    toast(err.message);
  }
});
window.addEventListener("resize", () => {
  if (dashboard && $("town").clientWidth !== townWidth) renderTown();
});

async function refresh() {
  $("pageError").hidden = true;
  try {
    await loadDashboard();
    await renderPending();
    if ($("offlineNote").hidden) await loadFeed();
  } catch (err) {
    $("pageError").textContent = err.message;
    $("pageError").hidden = false;
    if (!dashboard) $("headline").textContent = "The town didn't load";
  }
}

reconnect();
// The "Log a tree" shortcut on the app's icon opens the form directly.
if (new URLSearchParams(location.search).has("log")) {
  history.replaceState(null, "", "/");
  openForm();
}
