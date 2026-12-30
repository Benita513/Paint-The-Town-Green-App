// Shared by login.html and register.html.
const form = document.getElementById("authForm");
const error = document.getElementById("authError");
const button = form.querySelector("button");

drawTown(document.getElementById("town"), 0.55);

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  error.hidden = true;
  button.disabled = true;
  try {
    // A relative address works on localhost, on a phone and on a real domain.
    const res = await fetch(`/api/${form.dataset.action}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(Object.fromEntries(new FormData(form))),
    });
    if (res.ok) {
      location.replace("/");
      return;
    }
    const data = await res.json().catch(() => ({}));
    error.textContent = data.message || "Something went wrong. Try again.";
  } catch {
    error.textContent = "Can't reach the server. Check your connection.";
  }
  error.hidden = false;
  button.disabled = false;
});
