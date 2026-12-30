// Trees waiting to be sent, kept in the phone's own storage (IndexedDB).
// Loaded by the page and by the service worker, so a tree can be sent even
// after the app is closed on phones that support background sync.
const treeQueue = (() => {
  function open() {
    return new Promise((resolve, reject) => {
      const request = indexedDB.open("paint-the-town-green", 1);
      request.onupgradeneeded = () =>
        request.result.createObjectStore("pending", { keyPath: "id" });
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }

  async function store(mode, action) {
    const db = await open();
    try {
      return await new Promise((resolve, reject) => {
        const tx = db.transaction("pending", mode);
        const request = action(tx.objectStore("pending"));
        tx.oncomplete = () => resolve(request.result);
        tx.onerror = tx.onabort = () => reject(tx.error);
      });
    } finally {
      db.close();
    }
  }

  const put = (tree) => store("readwrite", (s) => s.put(tree));
  const remove = (id) => store("readwrite", (s) => s.delete(id));
  const all = async () =>
    (await store("readonly", (s) => s.getAll())).sort((a, b) => a.savedAt - b.savedAt);

  // Works on plain http too, where crypto.randomUUID does not exist.
  const newId = () =>
    Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) =>
      b.toString(16).padStart(2, "0")
    ).join("");

  // Sends one tree. The server recognises the id, so sending the same tree
  // twice after a dropped connection never counts it twice.
  // Returns "sent", "offline", "login", "other-account" or "refused".
  async function send(tree) {
    const form = new FormData();
    for (const [key, value] of Object.entries(tree.fields)) form.set(key, value);
    form.set("submission_id", tree.id);
    form.set("planter", tree.planter);
    form.set("photo", new Blob([tree.photo], { type: "image/jpeg" }), "tree.jpg");

    let res, data;
    try {
      res = await fetch("/api/trees", {
        method: "POST",
        body: form,
        signal: AbortSignal.timeout(60000),
      });
      data = await res.json();
    } catch {
      return { status: "offline" };
    }
    if (res.ok) {
      await remove(tree.id);
      return { status: "sent", points: data.points };
    }
    if (res.status === 401) return { status: "login" };
    if (res.status === 403) return { status: "other-account" };
    if (res.status >= 500 || res.status === 429) return { status: "offline" };
    return { status: "refused", message: data.message };
  }

  // Sends everything it can. A refused tree stays, with the reason, so the
  // person can decide what to do with it.
  async function sendAll() {
    let sent = 0;
    for (const tree of await all()) {
      if (tree.error) continue;
      const result = await send(tree);
      if (result.status === "sent") sent++;
      else if (result.status === "refused") await put({ ...tree, error: result.message });
      else if (result.status !== "other-account") return { sent, stopped: result.status };
    }
    return { sent };
  }

  return { put, remove, all, newId, send, sendAll };
})();
