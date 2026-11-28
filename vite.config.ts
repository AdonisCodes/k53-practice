import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { k53PackPlugin } from "./k53-pack-plugin.mjs";

export default defineConfig({
  base: "/k53-practice/",
  plugins: [react(), tailwindcss(), k53PackPlugin()],
});
