import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import HostApp from "./HostApp.jsx";

// no login in this tab: the login + signup page first (host.html?quick keeps the dev quick-login)
try {
  if (!sessionStorage.getItem("shell.session") && !location.search.includes("quick")) location.replace("/auth.html");
} catch {
  // storage blocked: stay on this page
}

createRoot(document.getElementById("root")).render(
  <StrictMode>
    <HostApp />
  </StrictMode>,
);
