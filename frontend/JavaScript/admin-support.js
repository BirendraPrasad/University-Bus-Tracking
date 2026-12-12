
(function () {
  const base = window.API_BASE_URL;
  const token = localStorage.getItem("access_token") ||
                sessionStorage.getItem("access_token") ||
                localStorage.getItem("token") ||
                sessionStorage.getItem("token");
  const root = document.getElementById("adminSupportList");
  if (!root) return;
  const msg = document.getElementById("adminSupportMessage");
  async function load() {
    root.textContent = "Loading support requests...";
    try {
      const res = await fetch(base + "/support/admin/requests", {
        headers: { Authorization: "Bearer " + token }
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || "Unable to load requests");
      root.innerHTML = "";
      if (!data.requests.length) { root.textContent = "No support requests found."; return; }
      data.requests.forEach(r => {
        const card = document.createElement("section");
        card.style.cssText = "background:white;border:1px solid #ddd;border-radius:12px;padding:18px;margin:14px 0";
        const h = document.createElement("h3"); h.textContent = "#" + r.display_number + " - " + r.subject;
        const student = document.createElement("p"); student.textContent = "Student: " + r.student_name + " (" + r.student_email + ")";
        const category = document.createElement("p"); category.textContent = "Category: " + r.category;
        const desc = document.createElement("p"); desc.textContent = r.description;
        const status = document.createElement("select");
        ["Pending", "In Progress", "Resolved"].forEach(v => {
          const o = document.createElement("option"); o.value = v; o.textContent = v; status.appendChild(o);
        });
        status.value = r.status;
        const response = document.createElement("textarea");
        response.rows = 3; response.maxLength = 5000;
        response.placeholder = "Write a response to the student...";
        response.value = r.admin_response || "";
        response.style.cssText = "display:block;width:100%;padding:10px;margin:10px 0";
        const save = document.createElement("button"); save.className = "support-save-btn"; save.textContent = "Save Update";
        save.addEventListener("click", async () => {
          save.disabled = true; msg.textContent = "Saving...";
          try {
            const result = await fetch(base + "/support/admin/requests/" + r.request_id, {
              method: "PATCH",
              headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
              body: JSON.stringify({ status: status.value, admin_response: response.value })
            });
            const body = await result.json();
            if (!result.ok) throw new Error(body.detail || "Update failed");
            msg.textContent = "Request #" + r.request_id + " updated.";
            load();
          } catch (e) { msg.textContent = e.message; save.disabled = false; }
        });
        card.append(h, student, category, desc, status, response, save);
        root.appendChild(card);
      });
    } catch (e) { root.textContent = e.message; }
  }
  document.getElementById("refreshSupportBtn")?.addEventListener("click", load);
  load();
})();
