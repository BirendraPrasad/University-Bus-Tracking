/*
 * University Bus Tracking - Common API Configuration
 * Automatically selects local or production backend.
 */
(function () {
    "use strict";

    const host = window.location.hostname;
    const isLocal = host === "localhost" || host === "127.0.0.1";

    window.API_BASE_URL = isLocal
        ? "http://127.0.0.1:8000"
        : "https://university-bus-tracking-api.onrender.com";

    console.info("University Bus API:", window.API_BASE_URL);
})();
