export { UA } from "../lib/httpFetch.js";
export { searchSuperseis, parseSuperseisHtml } from "./superseis.js";
export { searchStock, parseStockHtml } from "./stock.js";
export { searchCasaRica, parseCasaRicaHtml } from "./casarica.js";
export { searchFortis, parseFortisHtml } from "./fortis.js";
export {
  parseDattamaxHtml,
  extractDattamaxPrice,
  searchArete,
  searchSanCayetano,
  searchSupermas,
  searchLosJardines,
} from "./dattamax.js";
export { searchBiggie, mapBiggieItems } from "./biggie.js";
export { searchSalemma, parseSalemmaHtml } from "./salemma.js";
export { CANONICAL_SEARCHES, CANASTA_PRODUCTS } from "../data/canasta.js";
