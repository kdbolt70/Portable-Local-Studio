import { categoryOf, librarySource } from "./library.js";

// Subjects are discovery hints. Never use them to choose evidence or change permissions.
const subjects = [
  ["Emergency & Preparedness", /disaster|emergenc|preparedness|evacuat|flood|wildfire|outage|first aid|storm/i],
  ["Health & First Aid", /health|medical|medicine|first aid|hygiene|dental|caregiv|patient|injur/i],
  ["Food & Water", /food|cook|water|recipe|pantry|kitchen|canning|well water/i],
  ["Gardening & Agriculture", /garden|farm|poultry|agricultur|livestock|flock|vegetable|soil|compost/i],
  ["Home & Repair", /home|household|repair|maintenance|woodwork|plumb|hvac|appliance|retrofit|diy/i],
  ["Power & Electronics", /power|electri|electronic|generator|solar|batter|raspberry pi|microcontroller/i],
  ["Vehicles & Equipment", /vehicle|automotive|mechanic|small engine|equipment|motorcycle/i],
  ["Outdoors & Survival", /outdoor|survival|wilderness|hiking|hunt|fishing|trail|camping|forest/i],
  ["Maps & Navigation", /\bmaps?\b|navigation|geograph|topograph|\bgis\b/i],
  ["Communications", /communication|radio|antenna|gmrs/i],
  ["Science & Engineering", /engineer|science|chemistry|physic|math|astronom|robotic/i],
  ["Computers & Technology", /computer|network|software|linux|programm|algorithm|computing|router|developer|raspberry pi|freecad/i],
  ["Education", /educat|learn|textbook|course|language|teaching|wikiversity|wikibooks/i],
  ["General Reference", /reference|wikipedia|encyclop|dictionary|wiktionary/i],
  ["Books & Entertainment", /fiction|book|literat|novel|poe[mt]|tale|puzzle|reading|wikisource/i],
  ["History & Culture", /history|historic|culture|art history|archaeolog/i],
];

export const labels = { subject: "Subject", format: "Format", origin: "Source", collection: "Collection",
  publisher: "Publisher", year: "Edition / snapshot year", region: "Region" };

export function facets(book, file) {
  const text = [book.title, book.category, ...(book.topics || []), file?.title, file?.filename].join(" ");
  const site = categoryOf(book) === "websites";
  const edition = site ? book.issued : file?.editionOrMetadata;
  // A PDF creation or download date does not establish publication.
  const year = edition && !/created|retrieved|metadata|download/i.test(edition)
    ? edition.match(/\b(?:1[0-9]|20)\d{2}\b/)?.[0] : undefined;
  return {
    subject: subjects.filter(([,pattern])=>pattern.test(text)).map(([label])=>label),
    format: site ? "Offline website" : file?.ext?.toUpperCase() || "PDF",
    origin: book.provider === "personal" || book.type === "personal" ? "Personal" : "Included",
    collection: book.type === "personal" ? undefined : book.title,
    publisher: file?.publisher, year, region: book.region,
  };
}

export function optionsFor(books) {
  const options = Object.fromEntries(Object.keys(labels).map(k=>[k,new Set()]));
  for (const book of books) {
    for (const file of book.files?.length ? book.files : [null]) {
      for (const [k,v] of Object.entries(facets(book,file))) {
        for (const item of [v].flat()) if (item) options[k].add(item);
      }
    }
  }
  return Object.fromEntries(Object.entries(options).map(([k,v])=>[k,[...v].sort()]));
}

export function matchesFilters(book, file, filters) {
  const values = facets(book,file);
  return Object.entries(filters).every(([k,v])=>!v || [values[k]].flat().includes(v));
}

// Save identity only for files. Resolve all links against the live local catalog.
export function bookmark(source) {
  if (source.provider !== "kiwix") return { library: source.library, url: source.url };
  return { library: source.library, url: source.url, title: source.title, articlePath: source.articlePath };
}

export function restoreSaved(saved, books) {
  const byId = new Map(books.map(b=>[b.id,b]));
  return saved.flatMap(item=>{
    const book = byId.get(item.library);
    if (!book) return [];
    if (categoryOf(book) !== "websites") {
      const file = book.files.find(f=>f.url===item.url);
      return file ? [librarySource(book,file)] : [];
    }
    const site = librarySource(book);
    if (item.url === site.url) return [site];
    if (typeof item.title !== "string" || !item.url.startsWith(site.url)) return [];
    try {
      const url = new URL(item.url);
      if (!url.href.startsWith(site.url) || url.pathname !== item.articlePath) return [];
      return [librarySource(book,null,{title:item.title,url:item.url,articlePath:item.articlePath})];
    } catch { return []; }
  });
}
