import { ErrorBoundary } from "./components/ErrorBoundary.jsx";
import React from "react";
import { createRoot } from "react-dom/client";
import App from "./App.jsx";
import "./styles/study-theme.css";
import "./styles/app.css";
import "./styles/innovations.css";
import "./styles/question-banks.css";
import "./styles/video-notes.css";
createRoot(document.getElementById("root")).render(
  <React.StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </React.StrictMode>,
);
