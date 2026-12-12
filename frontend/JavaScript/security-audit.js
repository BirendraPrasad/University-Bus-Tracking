
(function () {
  "use strict";

  var $ = function (id) { return document.getElementById(id); };
  var page = $("view-security-audit");
  if (!page) return;

  var token = null;
  [localStorage, sessionStorage].some(function (store) {
    token = store.getItem("access_token");
    return !!token;
  });

  var base = window.API_BASE_URL;
  var rows = $("auditRows");

  function request(path) {
    if (!base || !token) return Promise.reject(new Error("API URL or admin token missing. Please login again."));
    return fetch(base + path, {
      headers: {"Accept":"application/json","Authorization":"Bearer " + token}
    }).then(function (response) {
      if (!response.ok) throw new Error("API error: " + response.status);
      return response.json();
    });
  }

  function safe(value) {
    return value === null || value === undefined || value === "" ? "—" : String(value);
  }

  function cell(row, value) {
    var td = document.createElement("td");
    td.textContent = safe(value);
    row.appendChild(td);
    return td;
  }

  function date(value) {
    if (!value) return "—";
    var d = new Date(value);
    return isNaN(d.getTime()) ? value : d.toLocaleString("en-IN");
  }

  function loadSummary() {
    return request("/security-audit/summary").then(function (data) {
      $("auditUsers").textContent = safe(data.total_users);
      $("auditRegistrations").textContent = safe(data.new_registrations_24h);
      $("auditActivities").textContent = safe(data.total_activities);
      $("auditAlerts").textContent = safe(data.security_alerts_30d);
    });
  }

  function showUser(userId) {
    return request("/security-audit/users/" + encodeURIComponent(userId)).then(function (u) {
      $("auditUserDetails").hidden = false;
      var info = $("auditUserInfo");
      info.replaceChildren();

      var fields = [
        ["Name",u.name],["User ID",u.user_id],["Email",u.email],
        ["Mobile",u.phone],["Role",u.role],["Registration",date(u.registration_date)],
        ["Account Status",u.is_active ? "Active" : "Inactive"],
        ["Last Activity",date(u.last_activity)],
        ["Total Support Requests",u.total_support_requests],
        ["Enrollment No.",u.enrollment_no],["Department",u.student_department || u.faculty_department],
        ["Semester",u.semester],["Employee ID",u.employee_id],
        ["License Number",u.license_number]
      ];

      var grid = document.createElement("div");
      grid.className = "audit-info-grid";
      fields.forEach(function (item) {
        var box = document.createElement("div");
        box.className = "audit-info-item";
        var label = document.createElement("span");
        label.textContent = item[0];
        var value = document.createElement("strong");
        value.textContent = safe(item[1]);
        box.append(label,value);
        grid.appendChild(box);
      });
      info.appendChild(grid);

      var eventBody = $("auditUserEvents");
      eventBody.replaceChildren();
      (u.activities || []).forEach(function (event) {
        var tr = document.createElement("tr");
        cell(tr,event.event_type);
        cell(tr,event.description);
        cell(tr,event.ip_address);
        cell(tr,date(event.created_at));
        eventBody.appendChild(tr);
      });
      if (!u.activities || !u.activities.length) {
        var tr = document.createElement("tr");
        var td = cell(tr,"No recorded activity yet.");
        td.colSpan = 4;
        eventBody.appendChild(tr);
      }
      $("auditUserDetails").scrollIntoView({behavior:"smooth",block:"start"});
    }).catch(function (error) {
      $("auditStatus").textContent = error.message;
    });
  }

  function loadLogs() {
    $("auditStatus").textContent = "Loading audit logs...";
    rows.replaceChildren();

    var params = new URLSearchParams();
    params.set("limit","500");
    var role = $("auditRole").value;
    var event = $("auditEvent").value;
    var search = $("auditSearch").value.trim();
    var from = $("auditFrom").value;
    var to = $("auditTo").value;
    if (role) params.set("role",role);
    if (event) params.set("event_type",event);
    if (search) params.set("search",search);
    if (from) params.set("from_date",from);
    if (to) params.set("to_date",to);

    return request("/security-audit/logs?" + params.toString()).then(function (data) {
      rows.replaceChildren();
      if (!Array.isArray(data) || !data.length) {
        var tr = document.createElement("tr");
        var td = cell(tr,"No audit records found.");
        td.colSpan = 6;
        td.className = "audit-empty";
        rows.appendChild(tr);
      } else {
        data.forEach(function (item) {
          var tr = document.createElement("tr");
          var userCell = cell(tr,item.user_name);
          if (item.user_id !== null && item.user_id !== undefined) {
            userCell.replaceChildren();
            var button = document.createElement("button");
            button.type = "button";
            button.className = "audit-user-link";
            button.textContent = safe(item.user_name) + " (#" + item.user_id + ")";
            button.addEventListener("click",function () { showUser(item.user_id); });
            userCell.appendChild(button);
          }
          cell(tr,item.user_role);
          cell(tr,item.event_type);
          cell(tr,date(item.created_at));
          cell(tr,item.ip_address);
          cell(tr,item.description);
          rows.appendChild(tr);
        });
      }
      $("auditStatus").textContent = "Showing " + data.length + " audit records. Logs are read-only.";
    }).catch(function (error) {
      $("auditStatus").textContent = error.message;
    });
  }

  function refresh() {
    loadSummary().catch(function (error) {
      $("auditStatus").textContent = "Summary: " + error.message;
    });
    loadLogs();
  }

  $("auditRefresh").addEventListener("click",refresh);
  $("auditFilter").addEventListener("click",loadLogs);

  var lastHash = "";
  window.addEventListener("hashchange",function () {
    if (location.hash === "#security-audit" && lastHash !== location.hash) {
      lastHash = location.hash;
      refresh();
    }
  });

  if (location.hash === "#security-audit") refresh();
})();
