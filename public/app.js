const summary = document.querySelector("#summary");
const channels = document.querySelector("#channels");
const deliveries = document.querySelector("#deliveries");
const dead = document.querySelector("#dead");
const updated = document.querySelector("#updated");
const error = document.querySelector("#error");

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (ch) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  }[ch]));
}

function chip(status) {
  return `<span class="chip ${escapeHtml(status)}">${escapeHtml(status)}</span>`;
}

function when(value) {
  if (!value) return "";
  return new Date(value).toLocaleString();
}

function render(stats, deliveryRows, deadRows) {
  summary.innerHTML = `
    <article class="card metric"><span>Median delivery latency</span><strong>${Math.round(stats.latencyP50Ms)} ms</strong></article>
    <article class="card metric"><span>Retries across all deliveries</span><strong>${stats.retries}</strong></article>`;

  channels.innerHTML = stats.channels.map((channel) => `
    <article class="card">
      <span>${escapeHtml(channel.channel)}</span>
      <strong>${escapeHtml(channel.health)}</strong>
      <p class="delivery-note">${channel.delivered} delivered · ${channel.inFlight} in flight · ${channel.dead} dead</p>
    </article>`).join("");

  deliveries.innerHTML = deliveryRows.length === 0
    ? `<p class="empty">No events yet. A signed POST to /api/v1/events will show up here.</p>`
    : `<table>
        <thead><tr><th>When</th><th>Type</th><th>Channel</th><th>Recipient</th><th>Status</th><th>Attempts</th></tr></thead>
        <tbody>
          ${deliveryRows.map((row) => `<tr>
            <td>${escapeHtml(when(row.queued_at))}</td>
            <td>${escapeHtml(row.type)}</td>
            <td>${escapeHtml(row.channel)}</td>
            <td><code>${escapeHtml(row.recipient)}</code></td>
            <td>${chip(row.status)}${row.last_error ? `<div class="delivery-note">${escapeHtml(row.last_error)}</div>` : ""}</td>
            <td>${escapeHtml(row.attempts)}</td>
          </tr>`).join("")}
        </tbody>
      </table>`;

  const open = deadRows.filter((row) => !row.replayed_at);
  dead.innerHTML = open.length === 0
    ? `<p class="empty">The dead-letter queue is empty.</p>`
    : `<table>
        <thead><tr><th>When</th><th>Channel</th><th>Recipient</th><th>Reason</th><th></th></tr></thead>
        <tbody>
          ${open.map((row) => `<tr>
            <td>${escapeHtml(when(row.created_at))}</td>
            <td>${escapeHtml(row.channel)}</td>
            <td><code>${escapeHtml(row.recipient)}</code></td>
            <td>${escapeHtml(row.reason)}</td>
            <td><button type="button" data-replay="${escapeHtml(row.id)}">Replay</button></td>
          </tr>`).join("")}
        </tbody>
      </table>`;
}

async function load() {
  try {
    const [statsResponse, deliveryResponse, deadResponse] = await Promise.all([
      fetch("/api/v1/stats"),
      fetch("/api/v1/deliveries"),
      fetch("/api/v1/dead-letters"),
    ]);
    if (!statsResponse.ok || !deliveryResponse.ok || !deadResponse.ok) throw new Error("status request failed");
    const stats = await statsResponse.json();
    const deliveryBody = await deliveryResponse.json();
    const deadBody = await deadResponse.json();
    render(stats, deliveryBody.deliveries, deadBody.deadLetters);
    error.hidden = true;
    updated.textContent = `Updated ${new Date().toLocaleTimeString()}`;
  } catch (err) {
    error.hidden = false;
    error.textContent = err instanceof Error ? err.message : "Could not load deliveries";
  }
}

dead.addEventListener("click", async (event) => {
  const button = event.target.closest("button[data-replay]");
  if (!button) return;
  button.disabled = true;
  const response = await fetch(`/api/v1/dead-letters/${button.dataset.replay}/replay`, { method: "POST" });
  if (!response.ok) {
    error.hidden = false;
    error.textContent = "Replay failed";
    button.disabled = false;
    return;
  }
  await load();
});

load();
setInterval(load, 2000);
