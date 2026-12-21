import { createRoot } from "react-dom/client";
import App from "./App";
import "./styles.css";
import { applyTheme, loadTheme } from "./theme";

applyTheme(loadTheme());   // before the first paint, so a light page does not flash dark

createRoot(document.getElementById("root")!).render(<App />);
