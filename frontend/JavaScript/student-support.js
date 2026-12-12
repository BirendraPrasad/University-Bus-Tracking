
(function () {
  const base = window.API_BASE_URL;
  const token = localStorage.getItem("access_token") ||
                sessionStorage.getItem("access_token") ||
                localStorage.getItem("token") ||
                sessionStorage.getItem("token");
  const form = document.getElementById("supportForm");
  if (!form) return;
  const headers = () => ({ "Authorization": "Bearer " + token, "Content-Type": "application/json" });
  const message = document.getElementById("supportMessage");
  const list = document.getElementById("mySupportRequests");

  async function loadRequests() {
    if (!token) { list.textContent = "Please login again to view your requests."; return; }
    try {
      const res = await fetch(base + "/support/requests", { headers: headers() });
      if (!res.ok) throw new Error("Could not load requests (" + res.status + ")");
      const data = await res.json();
      list.innerHTML = "";
      if (!data.requests.length) { list.textContent = "No support requests submitted yet."; return; }
      data.requests.forEach(r => {
        const card = document.createElement("article");
        card.style.cssText = "border:1px solid #ddd;border-radius:10px;padding:14px;margin:12px 0";
        const title = document.createElement("h4"); title.textContent = "#" + r.display_number + " - " + r.subject;
        const detail = document.createElement("p"); detail.textContent = r.category + " | " + r.status;
        const desc = document.createElement("p"); desc.textContent = r.description;
        const reply = document.createElement("p"); reply.textContent = r.admin_response ? "Admin response: " + r.admin_response : "No admin response yet.";
        card.append(title, detail, desc, reply); list.appendChild(card);
      });
    } catch (e) { list.textContent = e.message; }
  }

  form.addEventListener("submit", async e => {
    e.preventDefault();
    message.textContent = "Submitting...";
    try {
      const res = await fetch(base + "/support/requests", {
        method: "POST", headers: headers(),
        body: JSON.stringify({
          category: document.getElementById("supportCategory").value,
          subject: document.getElementById("supportSubject").value.trim(),
          description: document.getElementById("supportDescription").value.trim()
        })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || "Submission failed");
      message.textContent = "Request #" + data.display_number + " submitted successfully.";
      form.reset(); loadRequests();
    } catch (err) { message.textContent = err.message; }
  });
  loadRequests();
})();
