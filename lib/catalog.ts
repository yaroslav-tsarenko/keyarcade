import "server-only";
import {
  discountPct,
  GENRES,
  PLATFORMS as ALL_PLATFORMS,
  type Game,
  type Platform,
  type Genre,
  type Region,
  type ProductKind,
} from "@/lib/catalog-types";
import { listProducts, getProduct, isKinguinConfigured, type KinguinProduct } from "@/lib/kinguin";

// Retail markup applied on top of Kinguin's cheapest offer (their price is our
// cost). 1.30 = +30%. Change here and every quoted price on the site shifts.
const MARKUP = 1.3;

// Kinguin occasionally returns junk offers (mispriced collector listings, bad
// data) that surface as €1,000+ keys. Anything whose retail price lands above
// this ceiling is treated as noise and dropped from the storefront.
const MAX_RETAIL_EUR = 150;

// Server-side catalog. Pulls live products from Kinguin when configured and
// maps them onto our `Game` shape so the existing UI renders unchanged. Falls
// back to the local curated catalog whenever the API is unavailable, so the
// storefront always has stock to show.

// Kinguin's raw platform strings ("Uplay", "Origin", "Xbox Live", "GOG.com"…)
// don't match our labels verbatim, and several launchers aren't Steam at all.
// Map each known launcher onto the right label so e.g. a Ubisoft Connect title
// is never mislabelled "Steam" — a mismatch that drives refund claims.
const PLATFORM_SYNONYMS: [string, Platform][] = [
  ["playstation", "PlayStation"],
  ["psn", "PlayStation"],
  ["xbox", "Xbox"],
  ["nintendo", "Nintendo"],
  ["switch", "Nintendo"],
  ["ubisoft", "Ubisoft Connect"],
  ["uplay", "Ubisoft Connect"],
  ["ea app", "EA App"],
  ["ea play", "EA App"],
  ["origin", "EA App"],
  ["battle.net", "Battle.net"],
  ["battlenet", "Battle.net"],
  ["blizzard", "Battle.net"],
  ["rockstar", "Rockstar"],
  ["social club", "Rockstar"],
  ["gog", "GOG"],
  ["epic", "Epic"],
  ["steam", "Steam"],
];
const HUES: [string, string][] = [
  ["#b8300f", "#ffb800"],
  ["#5b2a86", "#d1417a"],
  ["#0e8c7f", "#182747"],
  ["#2a6df4", "#ffb800"],
  ["#182747", "#0e8c7f"],
];

function hash(s: string): number {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return h;
}

function mapPlatform(raw: string): Platform {
  const r = raw.toLowerCase();
  for (const [needle, platform] of PLATFORM_SYNONYMS) {
    if (r.includes(needle)) return platform;
  }
  return "Steam";
}

// A key locked to a sanctioned market cannot lawfully be sold, so it is not
// mapped onto a region at all — `null` drops the product from the catalogue.
const SANCTIONED_REGION_TERMS = [
  "cis",
  "russia",
  "russian",
  "belarus",
  "iran",
  "north korea",
  "syria",
  "cuba",
  "crimea",
  "donetsk",
  "luhansk",
];

// Kinguin flags most Russia-locked keys with a terse "RU VPN" region and puts
// the rest in the title ("RU VPN Required", "RU/CIS", "RU Language Only", "BR
// VPN Activated"), which the region terms above never matched. The acquirer
// wants every RU / BY / CIS / VPN-required listing gone, so both the region
// and the title are screened. RU and BY only count as upper-case standalone
// tokens — "Bound By Flame" is an ordinary game.
const RESTRICTED_CODES = /(?:^|[^A-Za-z])(RU|BY)(?![A-Za-z])/;
const RESTRICTED_WORDS = /\b(cis|vpn|russia|russian|belarus|belarusian)\b/i;

function isRestrictedText(text: string): boolean {
  return RESTRICTED_CODES.test(text) || RESTRICTED_WORDS.test(text);
}

/** True when a listing is region-locked to RU/BY/CIS or needs a VPN to
 *  activate — such keys must never be shown, recommended or sold. */
export function isRestrictedListing(p: { name: string; region: string }): boolean {
  return isRestrictedText(p.name) || isRestrictedText(p.region);
}

// Product lines we no longer carry, whatever the region:
// - Vouchers (TASK-213): "Crypto Voucher (BTC)", "… Uplay Voucher",
//   "FootballCoin … Voucher" — stored-value and crypto codes, not game keys.
// - GTA Online cash (TASK-215): Rockstar's terms forbid reselling in-game
//   currency, so every Shark / Cash Card — standalone or bundled with GTA V —
//   goes. Matched only on GTA titles: EA's "Origin Cash Card" wallet top-ups
//   and the plain GTA Online / GTA V keys stay listed.
const VOUCHER = /\bvouchers?\b/i;
const GTA_TITLE = /\b(grand theft auto|gta)\b/i;
const GTA_CASH = /\bshark\b.*\bcard\b|\bcash\s+card\b|\$\s?\d[\d,]*/i;

// - Money and payment cards (TASK-218): e-wallet and payment-system top-ups
//   (Payz, AstroPay, Neosurf, PayPal, Skrill, iCash.one…), every Rewarble / Evixcard
//   stored-value card, crypto cards (Binance, BitJem, Gift Me Crypto…) and
//   prepaid Visa / Mastercard / Amex. These are cash equivalents, not games.
//   Store gift cards (Amazon, Zalando…) and platform wallets (Steam, PSN,
//   Xbox, Google Play…) stay. Each rule needs a card-like word in the title
//   so games such as "Bitcoin Miner Steam CD Key" are never caught.
const PAYMENT_BRAND =
  /\b(rewarble|rewup|evixcard|payz|astropay|binance|neosurf|bitjem|gift me crypto|bitnovo|bitcard|bitsa|azteco|coinsbee|coinbase|kraken|bybit|okx|kucoin|gate\.io|digizani|paypal|skrill|neteller|paysafecard|flexepin|cashlib|cashtocode|transcash|toneo|perfect money|mifinity|jeton|ecopayz|ecovoucher|revolut|payeer|volet|advcash|webmoney|paysera|venmo|blue prepaid|flexicard|rixty|vanilla (visa|mastercard)|alipay|wechat (wallet|pay)|touch n go|au pay|quo card pay|smile pay|maxicard|icash(\.one)?|truemoney|maya ewallet|crypto fund trader)\b/i;
const CRYPTO_COIN =
  /\b(crypto|bitcoin|btc|eth|ethereum|usdt|usdc|tether|ltc|litecoin|doge|dogecoin|sol|solana|xrp)\b/i;
const PREPAID_CARD = /\b(visa|mastercard|american express|amex)\b|\bpcs\s+(mastercard|card|top)/i;
// A card-like word, or a face value ("$10", "€ 25", "100 CAD", "USD 50").
const CARD_LIKE =
  /gift\s*card|gift\s*code|\bcard\b|voucher|prepaid|top[-\s]?up|e-?reward|recharge|wallet|[€$£¥₹₺]\s?\d|\b\d+\s?(eur|usd|gbp|cad|aud|nzd|chf|pln|try|brl|jpy|krw|cny|inr|myr|sgd|hkd|mxn|zar|aed|sar|sek|nok|dkk|czk|huf|idr|php|thb|twd|cop)\b|\b(eur|usd|gbp|cad|aud|nzd|chf|pln|try|brl|jpy|krw|cny|inr|myr|sgd|hkd|mxn|zar|aed|sar|sek|nok|dkk|czk|huf|idr|php|thb|twd|cop)\s?\d/i;
const GAME_LIKE = /\b(steam|cd key|dlc|soundtrack|academy|course|pc|xbox|ps[45]|nintendo|origin|epic games|gog)\b/i;

function isMoneyCard(name: string): boolean {
  if (!CARD_LIKE.test(name)) return false;
  if (PAYMENT_BRAND.test(name)) return true;
  return (CRYPTO_COIN.test(name) || PREPAID_CARD.test(name)) && !GAME_LIKE.test(name);
}

function isDiscontinued(name: string): boolean {
  return VOUCHER.test(name) || (GTA_TITLE.test(name) && GTA_CASH.test(name)) || isMoneyCard(name);
}

function mapRegion(raw: string): Region | null {
  const r = raw.toLowerCase();
  if (SANCTIONED_REGION_TERMS.some((t) => r.includes(t))) return null;
  if (r.includes("eu")) return "EU";
  if (r.includes("us") || r.includes("na")) return "NA";
  if (r.includes("uk")) return "UK";
  return "Global";
}

// Kinguin's free-form genre strings ("First-Person Shooter", "Survival Horror",
// "Simulation"…) rarely match our fixed facet names verbatim, which left the
// Genre filter half-empty. Normalise each raw genre onto our enum so the facets
// actually populate.
function mapGenre(raw: string[]): Genre {
  for (const g of raw) {
    const s = g.toLowerCase();
    if (s.includes("shoot") || s.includes("fps")) return "Shooter";
    if (s.includes("horror")) return "Horror";
    if (s.includes("sport")) return "Sports";
    if (s.includes("sim")) return "Sim";
    if (s.includes("rpg") || s.includes("role")) return "RPG";
    if (s.includes("strateg")) return "Strategy";
    if (s.includes("racing") || s.includes("driv")) return "Racing";
    if (s.includes("indie") || s.includes("casual")) return "Indie";
    if (s.includes("action")) return "Action";
  }
  return "Action";
}

// A subscription (Game Pass, PS Plus, EA Play…) is a recurring-access product,
// not a game. Mislabelling one as "Game" put a game's feature list and PC
// system requirements on a subscription card, so it gets its own kind.
function mapKind(name: string): ProductKind {
  const n = name.toLowerCase();
  if (
    n.includes("game pass") ||
    n.includes("ps plus") ||
    n.includes("playstation plus") ||
    n.includes("ea play") ||
    n.includes("nintendo switch online") ||
    n.includes("subscription") ||
    /\b\d+\s*(month|day)s?\b/.test(n)
  )
    return "Subscription";
  if (n.includes("gift card") || n.includes("gift code") || n.includes("wallet") || n.includes("psn") && n.includes("card"))
    return "Gift card";
  if (n.includes(" dlc") || n.includes("season pass") || n.includes("expansion") || n.includes("add-on"))
    return "DLC";
  return "Game";
}

// Edition, when the title names one. Shown as a product fact instead of being
// buried in a long product name.
const EDITIONS = [
  "Ultimate Edition",
  "Deluxe Edition",
  "Gold Edition",
  "Premium Edition",
  "Complete Edition",
  "Definitive Edition",
  "Legendary Edition",
  "Game of the Year Edition",
  "Standard Edition",
];

function mapEdition(name: string): string {
  const n = name.toLowerCase();
  return EDITIONS.find((e) => n.includes(e.toLowerCase())) ?? "";
}

// Supplier descriptions are HTML. Strip the tags and collapse whitespace so the
// product page shows readable prose rather than markup.
function plain(html: string): string {
  return html
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/p>/gi, "\n\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

// A tagline must end on a sentence boundary — a mid-word cut reads as broken
// placeholder text, which is exactly what the storefront must not ship.
function toTagline(description: string): string {
  const text = plain(description);
  if (!text) return "";
  const firstSentence = text.split(/(?<=[.!?])\s/)[0];
  if (firstSentence.length <= 140) return firstSentence;
  const cut = text.slice(0, 140);
  return cut.slice(0, cut.lastIndexOf(" ")) + "…";
}

// Cost → retail: apply the markup, then round to a tidy .x9 style price point.
function retail(costEur: number): number {
  const marked = costEur * MARKUP;
  return Math.round(marked * 100) / 100;
}

// Returns null when the product cannot lawfully or honestly be listed — a
// sanctioned activation region, an RU/BY/CIS/VPN-locked key, or a product line
// we have discontinued (vouchers, GTA cash cards). Callers drop those rather
// than showing them, so search, rails, recommendations, wishlist and direct
// product links all lose them at once.
function toGame(p: KinguinProduct): Game | null {
  if (isRestrictedListing(p) || isDiscontinued(p.name)) return null;
  const region = mapRegion(p.region);
  if (!region) return null;
  const h = hash(p.id);
  const kind = mapKind(p.name);
  return {
    slug: p.slug,
    title: p.name,
    platform: mapPlatform(p.platform),
    region,
    genre: mapGenre(p.genres),
    kind,
    price: retail(p.priceEur),
    wasPrice: null,
    rating: 0,
    reviews: 0,
    // 0 means "the supplier did not tell us". Substituting the current year
    // would print a guess as a fact on the product page.
    releaseYear: p.releaseDate ? new Date(p.releaseDate).getFullYear() : 0,
    releaseDate: p.releaseDate ? p.releaseDate.slice(0, 10) : "",
    hue: HUES[h % HUES.length],
    tagline: toTagline(p.description),
    image: p.coverImage ?? p.screenshots[0] ?? null,
    description: plain(p.description),
    activationDetails: plain(p.activationDetails),
    // Only software carries PC system requirements. Printing them on a gift
    // card or a subscription is the misleading product data the audit flagged.
    systemRequirements: kind === "Game" || kind === "DLC" ? plain(p.systemRequirements) : "",
    developers: p.developers,
    publishers: p.publishers,
    languages: p.languages,
    regionNote: p.region,
    edition: mapEdition(p.name),
  };
}

// Live-only catalog: only real Kinguin products are shown. No mock fallback.
// `platform`/`genre`/`q` are pushed down to Kinguin so filtered pages (e.g. a
// platform tile or a genre landing) come back populated straight from the full
// 120k+ catalogue instead of being carved out of one small page client-side.
export interface CatalogQuery {
  limit?: number;
  page?: number;
  platform?: string;
  genre?: string;
  q?: string;
  /** Most recently listed first (Kinguin's newest ids) instead of oldest. */
  newest?: boolean;
}

// Our canonical platform names differ from the exact strings Kinguin filters on
// (verified against the live feed: "Xbox" → "Xbox One", "GOG" → "GOG.com",
// "Ubisoft Connect" → "Ubisoft", "Rockstar" → "Rockstar Games"). Sending the
// wrong string returns zero results, which is what left platform tiles empty.
const KINGUIN_PLATFORM: Record<string, string> = {
  Steam: "Steam",
  Epic: "Epic Games",
  Xbox: "Xbox One",
  PlayStation: "PlayStation",
  Nintendo: "Nintendo",
  GOG: "GOG.com",
  "Ubisoft Connect": "Ubisoft",
  "EA App": "EA App",
  "Battle.net": "Battle.net",
  Rockstar: "Rockstar Games",
};

// Our facet names differ from Kinguin's genre strings too ("Sports" → "Sport",
// "Sim" → "Simulation", "Shooter" → "FPS"); the rest match verbatim. Verified
// against the live feed — a wrong string returns zero, emptying the landing.
const KINGUIN_GENRE: Record<string, string> = {
  Sports: "Sport",
  Sim: "Simulation",
  Shooter: "FPS",
};

export async function getCatalog(
  opts: CatalogQuery | number = {},
): Promise<{ games: Game[]; live: boolean; total: number }> {
  const { limit = 48, page: pageNo = 1, platform, genre, q, newest } =
    typeof opts === "number" ? { limit: opts } : opts;
  if (!isKinguinConfigured()) return { games: [], live: false, total: 0 };
  try {
    const kinguinPlatform = platform ? (KINGUIN_PLATFORM[platform] ?? platform) : undefined;
    const kinguinGenre = genre ? (KINGUIN_GENRE[genre] ?? genre) : undefined;
    const page = await listProducts({
      limit,
      page: pageNo,
      platform: kinguinPlatform,
      genre: kinguinGenre,
      name: q,
      ...(newest ? { sortBy: "kinguinId", sortType: "desc" as const } : {}),
    });
    const games = page.items
      .filter((i) => i.priceEur > 0 && i.qty > 0)
      .map(toGame)
      .filter((g): g is Game => g !== null && g.price <= MAX_RETAIL_EUR);
    // `total` is Kinguin's full match count for this query — the real size of
    // the live catalogue, not just the page we pulled.
    return { games, live: true, total: page.total };
  } catch (e) {
    console.error("Kinguin catalog fetch failed:", e);
    return { games: [], live: false, total: 0 };
  }
}

// Depth of the initial catalog wall. The shop pre-loads WALL_PAGES pages of
// CATALOG_PAGE_SIZE, then the client keeps requesting page WALL_PAGES+1, +2…
// from /api/catalog, so the whole (often multi-thousand) match set is reachable
// by "Load more" rather than capped at the pre-loaded pool.
export const CATALOG_PAGE_SIZE = 100;
export const WALL_PAGES = 5;

// Deep catalog wall: pulls several pages in parallel (all sharing the same
// platform/genre/search filter) and merges them into one de-duplicated set, so
// the shop wall is hundreds of live keys deep instead of a single 96-item page.
export async function getCatalogWall(
  opts: Omit<CatalogQuery, "page" | "limit"> & { pages?: number; pageSize?: number } = {},
): Promise<{ games: Game[]; total: number }> {
  const { pages = WALL_PAGES, pageSize = CATALOG_PAGE_SIZE, platform, genre, q, newest } = opts;
  const results = await Promise.all(
    Array.from({ length: pages }, (_, i) =>
      getCatalog({ limit: pageSize, page: i + 1, platform, genre, q, newest }),
    ),
  );
  const bySlug = new Map<string, Game>();
  for (const r of results) for (const g of r.games) if (!bySlug.has(g.slug)) bySlug.set(g.slug, g);
  const games = [...bySlug.values()];
  const total = Math.max(results[0]?.total ?? 0, games.length);
  return { games, total };
}

// New releases (TASK-214). Kinguin's default order is oldest id first, so the
// home pool is mostly 2009–2013 back catalogue and a "newest" sort over it
// surfaced decade-old games. Its API cannot sort or filter by release date
// (only `kinguinId` / `updatedAt`), but the newest ids are the newest
// listings, so the recent releases are pulled from there and screened by the
// supplier's own release date.
const NEW_RELEASE_WINDOW_DAYS = 365;
const NEW_RELEASE_PAGES = 10;
const PRE_ORDER = /\bpre-?order\b/i;

/** Released within the last year, and actually out: the Delivery Policy says
 *  we sell nothing that cannot be delivered now, so pre-orders do not count. */
export function isNewRelease(g: Game, now = new Date()): boolean {
  if (!g.releaseDate || PRE_ORDER.test(g.title)) return false;
  const today = now.toISOString().slice(0, 10);
  const from = new Date(now.getTime() - NEW_RELEASE_WINDOW_DAYS * 86_400_000).toISOString().slice(0, 10);
  return g.releaseDate <= today && g.releaseDate >= from;
}

// One title is often listed several times (CD Key, Account, Altergift, one per
// region), which filled the new-release views with the same game four times.
// Listings with the same base title on the same platform count as one game;
// a PC and a PS5 release of it stay separate.
function baseTitle(title: string): string {
  return title
    .toLowerCase()
    .replace(/\s+(eu|us|na|uk|latam|row|global|pc|ps4|ps5|xbox|nintendo|steam|epic|gog|cd key|account|altergift)\b.*$/, "")
    .trim();
}

// Which listing represents the game: a plain CD key first (Account and
// Altergift listings are the supplier's workarounds), then the cheapest.
function preferListing(a: Game, b: Game): Game {
  const key = (g: Game) => /\bcd key\b/i.test(g.title);
  if (key(a) !== key(b)) return key(a) ? a : b;
  return b.price < a.price ? b : a;
}

function oneListingPerGame(games: Game[]): Game[] {
  const best = new Map<string, Game>();
  for (const g of games) {
    const id = `${baseTitle(g.title)}|${g.platform}`;
    const cur = best.get(id);
    best.set(id, cur ? preferListing(cur, g) : g);
  }
  return [...best.values()];
}

/** Every recent release in the newest slice of the catalogue, newest first,
 *  one listing per game. */
export async function getNewReleases(opts: { platform?: string; genre?: string } = {}): Promise<Game[]> {
  const { games } = await getCatalogWall({ ...opts, newest: true, pages: NEW_RELEASE_PAGES });
  return oneListingPerGame(games.filter((g) => isNewRelease(g))).sort((a, b) =>
    b.releaseDate.localeCompare(a.releaseDate),
  );
}

/** Games before DLC for the home rail and hero slot, when there are enough. */
function railOfNewReleases(games: Game[]): Game[] {
  const full = games.filter((g) => g.kind === "Game");
  return full.length >= 6 ? full : games;
}

// Slugs are `slugify(name, kinguinId)`, so the trailing segment is the id we
// fetch by. Live products only.
export async function getCatalogGame(slug: string): Promise<Game | null> {
  if (!isKinguinConfigured()) return null;
  const id = slug.split("-").pop();
  if (!id) return null;
  try {
    const product = await getProduct(id);
    if (!product || product.priceEur <= 0) return null;
    const game = toGame(product);
    return game && game.price <= MAX_RETAIL_EUR ? game : null;
  } catch (e) {
    console.error("Kinguin product fetch failed:", e);
    return null;
  }
}

// The price and name checkout charges for a line, resolved from the live
// product — never from the cart. Goes through getCatalogGame, so the same
// markup, restricted-listing filter and MAX_RETAIL_EUR cap that decide what the
// storefront shows also decide what can be bought and at what price. Returns
// null when the product cannot be resolved (unknown id, out of the catalogue,
// Kinguin not configured); checkout rejects such lines.
export async function resolveCheckoutLine(
  productId: string,
): Promise<{ productId: string; name: string; priceEur: number } | null> {
  // The id goes into a Kinguin URL path; refuse anything but a plain token.
  if (!/^[A-Za-z0-9]{1,40}$/.test(productId)) return null;
  const game = await getCatalogGame(productId);
  if (!game || !(game.price > 0)) return null;
  return { productId, name: game.title, priceEur: game.price };
}

// Checkout re-checks every line against the live product rather than trusting
// the cart: a key that was in someone's cart, or reached via an old direct
// link, before it was pulled must not be sellable.
export async function isSellable(productId: string, name: string): Promise<boolean> {
  if (isRestrictedText(name) || isDiscontinued(name)) return false;
  if (!isKinguinConfigured()) return true;
  const product = await getProduct(productId);
  return product !== null && toGame(product) !== null;
}

// Home-page data built entirely from live Kinguin products. Every rail below
// is a *view* of the same fetched pool — the store never invents a listing to
// fill a row, so an empty rail simply does not render.
export interface StageSlot {
  label: string;
  game: Game;
}

export interface HomeData {
  /** Hero stage: the headline slot first, then the queue beside it. */
  stage: StageSlot[];
  deals: Game[];
  topCharts: Game[];
  fresh: Game[];
  underTen: Game[];
  byPlatform: { platform: string; games: Game[] }[];
  genres: string[];
  ticker: string[];
  /** Full size of the live catalogue (Kinguin match count), for the trust band. */
  keysLive: number;
}

const EMPTY_HOME: HomeData = {
  stage: [],
  deals: [],
  topCharts: [],
  fresh: [],
  underTen: [],
  byPlatform: [],
  genres: [],
  ticker: [],
  keysLive: 0,
};

/** How many rows the hero queue holds. Enough to be worth scrolling, few
 *  enough that the whole list is still one glance per row. */
const STAGE_MAX = 14;

/** How many pages of live products to pull for the home pool. A wider pool
 *  means the rails stop repeating the same handful of titles and the smaller
 *  storefronts (Xbox, GOG…) have enough stock to fill a carousel. */
const HOME_PAGES = 3;
const HOME_PAGE_SIZE = 100;

export async function getHomeData(): Promise<HomeData> {
  // Pull several pages in parallel and merge into one de-duplicated pool.
  const [pages, newReleases] = await Promise.all([
    Promise.all(
      Array.from({ length: HOME_PAGES }, (_, i) =>
        getCatalog({ limit: HOME_PAGE_SIZE, page: i + 1 }),
      ),
    ),
    getNewReleases().then(railOfNewReleases),
  ]);
  const bySlug = new Map<string, Game>();
  for (const p of pages) for (const g of p.games) if (!bySlug.has(g.slug)) bySlug.set(g.slug, g);
  const games = [...bySlug.values()];
  // The headline number is the true catalogue size, not how many keys happen
  // to be on show in the rails below.
  const total = Math.max(pages[0]?.total ?? 0, games.length);

  const withImg = games.filter((g) => g.image);
  const pool = withImg.length >= 12 ? withImg : games;
  if (pool.length === 0) return EMPTY_HOME;

  // The headline slot: the priciest title that still sits in a believable AAA
  // band, so the hero never leads with an outlier.
  const HERO_MAX_EUR = 70;
  const byPrice = [...pool].sort((a, b) => b.price - a.price);
  const headline =
    byPrice.find((g) => g.price <= HERO_MAX_EUR && g.image) ??
    byPrice.find((g) => g.price <= HERO_MAX_EUR) ??
    byPrice[0];

  const rest = pool.filter((g) => g.slug !== headline.slug);
  const deals = rest.filter((g) => discountPct(g) > 0).sort((a, b) => discountPct(b) - discountPct(a));
  // Only titles the supplier dates within the last year count as new; with
  // none in stock the slot and rail stay empty rather than showing old games.
  const fresh = newReleases.filter((g) => g.slug !== headline.slug && g.image);

  // "Up next" tiles are labelled from what the product actually is — a slot is
  // skipped rather than filled with something that does not fit the label.
  const used = new Set([headline.slug]);
  const take = (g: Game | undefined, label: string): StageSlot | null => {
    if (!g || used.has(g.slug)) return null;
    used.add(g.slug);
    return { label, game: g };
  };
  // The four curated slots lead; the rest of the pool follows so the queue
  // beside the stage is a list worth scrolling rather than four tiles and a
  // lot of white. Tail labels state a fact about the row — the discount if
  // there is one, otherwise the storefront — never an invented category.
  const curated = [
    { label: "Featured", game: headline },
    take(deals[0], "Deal of the day"),
    take(fresh[0], "New release"),
    take(deals[1], "Also on sale"),
  ].filter((s): s is StageSlot => s !== null);

  const tail = rest
    .filter((g) => !used.has(g.slug))
    .slice(0, STAGE_MAX - curated.length)
    .map((g) => {
      const off = discountPct(g);
      return { label: off > 0 ? `${off}% off` : g.platform, game: g };
    });

  const stage = [...curated, ...tail];

  // The category rails are handed *disjoint* slices of the pool so the store
  // stops showing the same handful of keys under every heading. Each rail keeps
  // its own character: cheap under €10, newest fresh, the pricier remainder as
  // the "chart". `used` already holds every key on the hero stage.
  const notUsed = (g: Game) => !used.has(g.slug);

  const cheap = rest.filter((g) => notUsed(g) && g.price < 10);
  const cheapest = rest.filter(notUsed).sort((a, b) => a.price - b.price);
  const underTen = (cheap.length >= 6 ? cheap.sort((a, b) => a.price - b.price) : cheapest).slice(0, 12);
  underTen.forEach((g) => used.add(g.slug));

  const freshRail = fresh.filter(notUsed).slice(0, 12);
  freshRail.forEach((g) => used.add(g.slug));

  // Rating/reviews aren't carried by the live feed, so the "chart" leads with
  // the pricier AAA remainder — a distinct set from the cheap and fresh rails.
  const topCharts = rest.filter(notUsed).sort((a, b) => b.price - a.price).slice(0, 10);
  topCharts.forEach((g) => used.add(g.slug));

  // Platform rows draw from the whole pool (a key belongs to exactly one
  // storefront, so these never overlap each other) and now have a much larger
  // pool to fill from, so smaller stores like Xbox reach a full carousel.
  const byPlatform = ALL_PLATFORMS.map((platform) => ({
    platform,
    games: pool.filter((g) => g.platform === platform).slice(0, 12),
  })).filter((row) => row.games.length >= 4);

  const genres = GENRES.filter((genre) => pool.some((g) => g.genre === genre));

  const ticker = pool.slice(0, 8).map((g) => {
    const name = g.title.replace(/\s+(CD Key|Key|Steam|Ubisoft Connect|PC).*$/i, "").slice(0, 36);
    return `${name} €${g.price.toFixed(2)}`;
  });

  return {
    stage,
    deals: deals.slice(0, 12),
    topCharts,
    fresh: freshRail,
    underTen,
    byPlatform,
    genres,
    ticker,
    keysLive: total,
  };
}
