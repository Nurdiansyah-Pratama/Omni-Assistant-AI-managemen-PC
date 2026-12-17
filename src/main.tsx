import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { installTauriBridgeIfNeeded } from "./tauriBridge";
import "./styles/index.css";

installTauriBridgeIfNeeded();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
