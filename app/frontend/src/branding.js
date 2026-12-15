// Shared shell identity. Localized labels can place the name anywhere.
const name = import.meta.env.VITE_APP_NAME || "Pepper";
const ask = { en: name => `Ask ${name}` };
const language = document.documentElement.lang.split("-")[0];
export const brand = { name, title: name, logo: "/pepper.png", ask: (ask[language] || ask.en)(name) };
