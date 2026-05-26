function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

function normalizeUnit(unit) {
  return (unit || "pcs").trim() || "pcs";
}

let shoppingItems = [];

function getDefaultExpiryDate(category) {
  const date = new Date();
  if (category === "vegetables") {
    date.setDate(date.getDate() + 7);
  } else if (category === "medicines") {
    date.setDate(date.getDate() + 365);
  } else if (category === "grains" || category === "pulses") {
    date.setDate(date.getDate() + 180);
  } else {
    date.setDate(date.getDate() + 30);
  }
  return date.toISOString().split("T")[0];
}

document.addEventListener("DOMContentLoaded", async () => {
  if (!APP.requireAuth()) return;

  const form = document.getElementById("shoppingForm");
  const refreshSuggestionsBtn = document.getElementById("refreshSuggestionsBtn");

  form?.addEventListener("submit", addShoppingItem);
  refreshSuggestionsBtn?.addEventListener("click", loadShoppingSuggestions);

  await loadShoppingList();
  await loadShoppingSuggestions();
});

async function loadShoppingList() {
  try {
    const data = await APP.apiFetch("/items/shopping/list");
    shoppingItems = data;
    const tbody = document.getElementById("shoppingBody");
    tbody.innerHTML = "";

    if (!data.length) {
      tbody.innerHTML = "<tr><td colspan='5'>No items to buy.</td></tr>";
      return;
    }

    data.forEach((item) => {
      const tr = document.createElement("tr");
      tr.innerHTML = `
        <td>${escapeHtml(item.name)}</td>
        <td>${escapeHtml(item.category)}</td>
        <td>
          <input class="shopping-inline-input" id="qty-${item._id}" type="number" min="1" step="1" value="${Number(item.qtyNeeded || 1)}">
        </td>
        <td>
          <input class="shopping-inline-input" id="unit-${item._id}" value="${escapeHtml(item.unit || "pcs")}">
        </td>
        <td>
          <button onclick="updateShoppingItem('${item._id}')">Save</button>
          <button onclick="buyItem('${item._id}')">Bought</button>
        </td>
      `;

      tbody.appendChild(tr);
    });
  } catch (err) {
    alert(err.message);
  }
}

async function loadShoppingSuggestions() {
  const box = document.getElementById("suggestionsBox");
  if (!box) return;

  try {
    const data = await APP.apiFetch("/items/shopping/suggestions");
    box.innerHTML = "";

    if (!data.length) {
      box.innerHTML = "<p class='muted'>No previous inventory suggestions yet.</p>";
      return;
    }

    data.forEach((item) => {
      const card = document.createElement("div");
      card.className = "suggestion-card";
      card.innerHTML = `
        <div class="suggestion-card-title">${escapeHtml(item.name)}</div>
        <div class="suggestion-card-meta">${escapeHtml(item.category)}</div>
        <div class="suggestion-edit-row">
          <input id="suggestion-qty-${item._id}" type="number" min="1" step="1" value="${Number(item.qtyNeeded || 1)}">
          <input id="suggestion-unit-${item._id}" value="${escapeHtml(item.unit || "pcs")}">
        </div>
        <button type="button" class="suggestion-add-btn">Add</button>
      `;

      const button = card.querySelector(".suggestion-add-btn");
      button?.addEventListener("click", () => addSuggestionToShopping(item._id, item.name, item.category));
      box.appendChild(card);
    });
  } catch (err) {
    box.innerHTML = `<p class="muted">${escapeHtml(err.message)}</p>`;
  }
}

async function removeItem(id) {
  try {
    await APP.apiFetch(`/items/shopping/${id}`, { method: "DELETE" });
    await loadShoppingList();
    await loadShoppingSuggestions();
  } catch (err) {
    alert(err.message);
  }
}

async function buyItem(id) {
  const item = shoppingItems.find(x => x._id === id);
  if (!item) return;

  const qtyNeededInput = document.getElementById(`qty-${id}`);
  const unitInput = document.getElementById(`unit-${id}`);
  const qty = Number(qtyNeededInput?.value || 1);
  const unit = normalizeUnit(unitInput?.value || "pcs");

  const defaultDate = getDefaultExpiryDate(item.category);
  const expiryDateInput = prompt(`Enter expiry date for ${item.name} (YYYY-MM-DD):`, defaultDate);
  if (expiryDateInput === null) return; // user cancelled

  const dateRegex = /^\d{4}-\d{2}-\d{2}$/;
  let expiryDate = expiryDateInput.trim();
  if (!dateRegex.test(expiryDate)) {
    alert("Invalid date format. Using default: " + defaultDate);
    expiryDate = defaultDate;
  }

  const priceInput = prompt(`Enter price for ${item.name} (optional):`, "0");
  if (priceInput === null) return; // user cancelled
  const price = Number(priceInput) || 0;

  try {
    const data = await APP.apiFetch(`/items/shopping/${id}/buy`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify({ qty, unit, expiryDate, price })
    });

    alert(data.message || "Item bought and added to inventory!");
    await loadShoppingList();
    await loadShoppingSuggestions();
  } catch (err) {
    alert(err.message);
  }
}

async function updateShoppingItem(id) {
  const qtyNeeded = Number(document.getElementById(`qty-${id}`)?.value);
  const unit = normalizeUnit(document.getElementById(`unit-${id}`)?.value);

  try {
    const data = await APP.apiFetch(`/items/shopping/${id}`, {
      method: "PUT",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify({ qtyNeeded, unit })
    });

    alert(data.message || "Shopping item updated");
    await loadShoppingList();
  } catch (err) {
    alert(err.message);
  }
}

async function addShoppingPayload({ name, category, qtyNeeded, unit }) {
  const data = await APP.apiFetch("/items/shopping", {
    method: "POST",
    headers: {
      "Content-Type": "application/json"
    },
    body: JSON.stringify({ name, category, qtyNeeded, unit })
  });

  await loadShoppingList();
  await loadShoppingSuggestions();
  return data;
}

async function addSuggestionToShopping(id, name, category) {
  const qtyNeeded = Number(document.getElementById(`suggestion-qty-${id}`)?.value);
  const unit = normalizeUnit(document.getElementById(`suggestion-unit-${id}`)?.value);

  try {
    const data = await addShoppingPayload({ name, category, qtyNeeded, unit });
    alert(data.message || "Suggestion added to shopping list");
  } catch (err) {
    alert(err.message);
  }
}

async function addShoppingItem(event) {
  event.preventDefault();

  const name = document.getElementById("shoppingName").value.trim();
  const category = document.getElementById("shoppingCategory").value;
  const qtyNeeded = Number(document.getElementById("shoppingQtyNeeded").value);
  const unit = normalizeUnit(document.getElementById("shoppingUnit").value);

  try {
    const data = await addShoppingPayload({ name, category, qtyNeeded, unit });

    alert(data.message || "Added to shopping list");
    event.target.reset();
    document.getElementById("shoppingQtyNeeded").value = 1;
    document.getElementById("shoppingUnit").value = "pcs";
  } catch (err) {
    alert(err.message);
  }
}

function logout() {
  APP.clearSession();
  window.location.href = "login.html";
}

window.removeItem = removeItem;
window.buyItem = buyItem;
window.updateShoppingItem = updateShoppingItem;
window.addSuggestionToShopping = addSuggestionToShopping;
window.logout = logout;

