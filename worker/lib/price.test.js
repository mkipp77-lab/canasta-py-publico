import assert from "node:assert/strict";
import { test } from "node:test";
import {
  parseGs,
  matchScore,
  pickBestOffer,
  pickCheapestSameNameOffer,
  isStrongNameMatch,
  extractSizes,
  sizesCompatible,
  typeCompatible,
  brandCompatible,
  guessBrandAliasesFromTitle,
} from "./price.js";
import { parseSuperseisHtml } from "../connectors/superseis.js";
import { parseStockHtml } from "../connectors/stock.js";
import { parseCasaRicaHtml } from "../connectors/casarica.js";

test("parseGs handles PY formats", () => {
  assert.equal(parseGs("₲ 7.700"), 7700);
  assert.equal(parseGs("Gs  53.700"), 53700);
  assert.equal(parseGs("₲. 12.100"), 12100);
  assert.equal(parseGs("bad"), null);
});

test("extractSizes treats trailing KG on produce as 1 kg", () => {
  const sizes = extractSizes("TOMATE SANTA CRUZ KG");
  assert.ok(sizes.some((s) => s.kind === "mass" && s.base === 1000));
  assert.equal(
    sizesCompatible("TOMATE SANTA CRUZ KG", "TOMATE SANTA CRUZ POR KILO"),
    true,
  );
  assert.equal(
    sizesCompatible("TOMATE SANTA CRUZ KG", "Tomate perita-santacruz x kg."),
    true,
  );
});

test("extractSizes parses PY thousands 2.000 ml as 2 L", () => {
  const sizes = extractSizes("Gaseosa Sprite limon descartabe de 2.000 ml.");
  assert.ok(sizes.some((s) => s.kind === "volume" && s.base === 2000));
  assert.equal(
    sizesCompatible("gaseosa sprite 2 litros", "Gaseosa Sprite limon descartabe de 2.000 ml."),
    true,
  );
});

test("typeCompatible rejects alcohol de quemar for etílico", () => {
  assert.equal(
    typeCompatible("alcohol etilico 1 litro", "Alcohol de Quemar Alcofuego de 1.000 ml."),
    false,
  );
  assert.equal(
    typeCompatible("alcohol etilico 1 litro", "ALCOHOL RECTIFICADO AL 70PRC 1LT AMITA"),
    true,
  );
  assert.equal(
    typeCompatible("alcohol etilico 1 litro", "ALCOHOL DESINGEL ETILICO AL 70% 1L"),
    true,
  );
});

test("typeCompatible rejects canned pelado for fresh tomate perita kg", () => {
  assert.equal(
    typeCompatible("TOMATE PERITA X KG**.-", "TOMATE PELADO PERITA ARCOR 400GR."),
    false,
  );
  assert.equal(
    typeCompatible("TOMATE PERITA X KG", "Tomate perita pelado arcor 400gr"),
    false,
  );
  assert.equal(
    typeCompatible("TOMATE PERITA X KG", "TOMATE PERITA X KG"),
    true,
  );
  // Explicit canned query may still match canned
  assert.equal(
    typeCompatible("tomate pelado perita arcor 400gr", "TOMATE PELADO PERITA ARCOR 400GR"),
    true,
  );
});

test("sizesCompatible rejects kg vs 400g tomate", () => {
  assert.equal(
    sizesCompatible("TOMATE PERITA X KG**.-", "TOMATE PELADO PERITA ARCOR 400GR."),
    false,
  );
});

test("typeCompatible rejects wrong oil type / mayo for girasol", () => {
  assert.equal(
    typeCompatible("aceite girasol cocinero 900 ml", "ACEITE DE SOJA COCINERO 900ML"),
    false,
  );
  assert.equal(
    typeCompatible("aceite girasol cocinero 900 ml", "MAYONESA BC GIRASOL DIET 500GR"),
    false,
  );
  assert.equal(
    typeCompatible("aceite girasol cocinero 900 ml", "ACEITE COCINERO GIRASOL PET 900ML"),
    true,
  );
  assert.equal(
    typeCompatible("aceite de soja 900 ml", "ACEITE COCINERO GIRASOL PET 900ML"),
    false,
  );
});

test("typeCompatible rejects ajo frito, sprite zero, ñoquis as papa", () => {
  assert.equal(typeCompatible("ajo en malla 3 unidades", "AJO FRITO LIDER 100GR"), false);
  assert.equal(typeCompatible("ajo en malla 3 unidades", "AJO EN MALLA X 3 UND"), true);
  assert.equal(typeCompatible("ajo en malla 3 unidades", "AJO EN MALLA 3 X 1"), true);
  assert.equal(typeCompatible("ajo en malla 3 unidades", "AJO DE CABEZA 1 UN MEDIANO"), false);
  assert.equal(typeCompatible("ajo en malla 3 unidades", "AJO TRITURADO LIDER 1KG"), false);
  assert.equal(
    typeCompatible("ajo en malla 3 unidades", "ACEITE BORGES AROMATICA AJO FRITO 200ML"),
    false,
  );
  assert.equal(typeCompatible("ajo en malla 3 unidades", "PAN DE AJO X KG"), false);
  assert.equal(typeCompatible("ajo en malla 3 unidades", "CHORIZO TOSCANO C AJO X KILO"), false);
  assert.equal(typeCompatible("ajo en malla 3 unidades", "TEMPERO ARISCO AJO Y SAL 1KG"), false);
  assert.equal(
    typeCompatible("gaseosa sprite 2 litros", "Gaseosa Limón Zero Azúcar Sprite 2 litros"),
    false,
  );
  assert.equal(
    typeCompatible("gaseosa sprite 2 litros", "GASEOSA SPRITE RETORNABLE 2 LITROS"),
    true,
  );
  assert.equal(typeCompatible("papa 1 kg", "ÑOQUIS CON PAPA 1KG EDWARD"), false);
  assert.equal(typeCompatible("papa 1 kg", "PAPA NEGRA X KL"), true);
  assert.equal(typeCompatible("cebolla 1 kg", "PAN DE CEBOLLA SALEMMA X KG"), false);
  assert.equal(typeCompatible("cacao nesquik 400 g", "YOGURT CON CEREALES NESQUIK"), false);
  assert.equal(typeCompatible("carbon vegetal", "BICARBONATO DE SODIO ARCOR 500G"), false);
  assert.equal(typeCompatible("carbón", "BICARBONATO LA PARAGUAYA 1KG"), false);
  assert.equal(typeCompatible("carbon vegetal kg", "CARBON VEGETAL X KG"), true);
  assert.equal(typeCompatible("ajo", "MAJAO TRADICIONAL X KG"), false);
});

test("extractSizes parses ajo malla pack counts", () => {
  assert.ok(extractSizes("AJO MAXI AJO MALLA UNIDAD X3").some((s) => s.kind === "count" && s.base === 3));
  assert.ok(extractSizes("Ajo en Malla por 3 Uni.").some((s) => s.kind === "count" && s.base === 3));
  assert.ok(extractSizes("AJO EN MALLA 3 X 1").some((s) => s.kind === "count" && s.base === 3));
  assert.ok(extractSizes("AJO EN MALLA x3").some((s) => s.kind === "count" && s.base === 3));
  assert.ok(extractSizes("AJO PORA EN MALLA X 3 MAXI").some((s) => s.kind === "count" && s.base === 3));
  assert.equal(sizesCompatible("ajo en malla 3 unidades", "Ajo en Malla Kai Puente 3 unidades"), true);
  assert.equal(sizesCompatible("ajo en malla 3 unidades", "Ajo en Malla Kai Puente 2 unidades"), false);
  assert.equal(sizesCompatible("ajo en malla 3 unidades", "AJO MAXI EN MALLA X 3 UND"), true);
});

test("typeCompatible rejects pie limon, whiskas sardina, grasa/bbq costilla, mandioca pelada", () => {
  assert.equal(typeCompatible("limon 1 kg", "PIE LIMON KG"), false);
  assert.equal(typeCompatible("limon 1 kg", "LIMON JAPONES X KILO"), true);
  assert.equal(
    typeCompatible("sardina en lata", "ALIMENTO PARA GATO WHISKAS ADULTO SARDINA 85GR"),
    false,
  );
  assert.equal(
    typeCompatible("sardina en lata", "SARDINA VAN CAMP EN ACEITE LATA 425 GR"),
    true,
  );
  assert.equal(typeCompatible("costilla de cerdo 1 kg", "GRASA DE CERDO X KILO"), false);
  assert.equal(
    typeCompatible(
      "costilla de cerdo 1 kg",
      "Costilla de Cerdo El Patron en Salsa de Barbacoa x kg.",
    ),
    false,
  );
  assert.equal(typeCompatible("costilla de cerdo 1 kg", "COSTILLA DE CERDO X KG"), true);
  assert.equal(
    typeCompatible("mandioca 1 kg", "MANDIOCA PELADA CAMPO RICO CONGE 1 KG"),
    false,
  );
  assert.equal(typeCompatible("mandioca 1 kg", "MANDIOCA LIDER 1KG"), false);
  assert.equal(typeCompatible("mandioca 1 kg", "Mandioca Señor Mandioca de 1.000 gr."), false);
  assert.equal(
    typeCompatible("mandioca 1 kg", "MANDIOCA EL PATRÓN PRE COCINADA CON 1 KG"),
    false,
  );
  assert.equal(typeCompatible("mandioca 1 kg", "MANDIOCA HERVIDA X KG"), false);
  assert.equal(typeCompatible("mandioca 1 kg", "MANDIOCA X KG"), true);
  assert.equal(
    typeCompatible(
      "gaseosa coca cola 2 litros",
      "GASEOSA COCA COLA S/AZUCAR DESCARTABLE 2 LT.",
    ),
    false,
  );
  assert.equal(
    typeCompatible(
      "toallas higienicas normales con alas",
      "Toallas higienicas femeninas nocturnas Nosotras 8 unidades",
    ),
    false,
  );
});


test("typeCompatible rejects parbolizado and wrong tipo", () => {
  assert.equal(
    typeCompatible("arroz tipo 1 5 kg", "ARROZ CHINES PARBOLIZADO TIPO I 5KG"),
    false,
  );
  assert.equal(typeCompatible("arroz tipo 1 5 kg", "ARROZ TIPO 3 BOLSA 5 KG"), false);
  assert.equal(typeCompatible("arroz tipo 1 5 kg", "ARROZ TIPO 1 BOLSA 5 KG"), true);
});

test("pickBestOffer ignores 250g when asking 5kg", () => {
  const best = pickBestOffer("arroz tipo 1 5 kg", [
    { name: "ARROZ LARGO FINO TIPO I MICKEY 250GR", price_gs: 2450 },
    { name: "ARROZ CHINES PARBOLIZADO TIPO I 5KG", price_gs: 43550 },
    { name: "ARROZ TIPO 1 BOLSA 5 KG SUPREMO", price_gs: 28000 },
  ]);
  assert.ok(best);
  assert.equal(best.price_gs, 28000);
});

test("matchScore prefers overlapping tokens", () => {
  assert.ok(
    matchScore("leche entera 1 litro", "Leche entera La Fortuna 1 litro") >
      matchScore("leche entera 1 litro", "Leche en polvo 800gr"),
  );
});

test("brandCompatible requires reference brand", () => {
  const aliases = ["coca cola", "cocacola"];
  assert.equal(brandCompatible("Gaseosa Coca Cola 2 litros", aliases), true);
  assert.equal(brandCompatible("Gaseosa sabor cola Niko 2 litros", aliases), false);
  assert.equal(brandCompatible("Gaseosa De La Costa 2lt", aliases), false);
});

test("pickBestOffer prefers Coca-Cola over Niko when brand set", () => {
  const best = pickBestOffer(
    "gaseosa coca cola 2 litros",
    [
      { name: "Gaseosa sabor cola Niko 2 litros", price_gs: 4800 },
      { name: "Gaseosa Coca Cola descartable 2 litros", price_gs: 14900 },
      { name: "Gaseosa De La Costa cola 2lt", price_gs: 4800 },
    ],
    0.5,
    ["coca cola", "cocacola"],
  );
  assert.ok(best);
  assert.equal(best.price_gs, 14900);
  assert.match(best.name, /coca/i);
});

test("typeCompatible rejects multipacks for single bottle query", () => {
  assert.equal(
    typeCompatible(
      "gaseosa coca cola 2 litros",
      "GASEOSA COCA COLA 2L 2 UN PACK",
    ),
    false,
  );
  assert.equal(
    typeCompatible(
      "gaseosa coca cola 2 litros",
      "Gaseosa Coca-Cola y Fanta pack 2 unidades Coca Cola 2 litros",
    ),
    false,
  );
  assert.equal(
    typeCompatible("gaseosa coca cola 2 litros", "Gaseosa Coca Cola descartable 2 litros"),
    true,
  );
});

test("typeCompatible rejects eggs/pasta and extracto/atun confusions", () => {
  assert.equal(
    typeCompatible("huevos docena 12 unidades", "FIDEO ANITA SPAGHETTINI AL HUEVO 400GR"),
    false,
  );
  assert.equal(
    typeCompatible("huevos docena 12 unidades", "HUEVOS YEMITA X 12 UNID"),
    true,
  );
  assert.equal(
    typeCompatible("extracto de tomate la campagnola", "ATUN LA CAMPAGNOLA EN ACEITE 170GR"),
    false,
  );
  assert.equal(
    typeCompatible("servilletas elite 50 unidades", "PAÑUELOS FACIAL ELITE DESECH"),
    false,
  );
});

test("brand filter drops wrong shampoo brands", () => {
  const best = pickBestOffer(
    "shampoo sedal 650 ml",
    [
      { name: "SHAMPOO CAREY NUTRILEA 340GR", price_gs: 14000 },
      { name: "SHAMPOO L'OREAL 370ML", price_gs: 51900 },
      { name: "SHAMPOO SEDAL CERAMIDAS 650ML", price_gs: 28900 },
    ],
    0.5,
    ["sedal"],
    ["shampoo", "sedal"],
  );
  assert.ok(best);
  assert.match(best.name, /sedal/i);
});

test("parseSuperseisHtml", () => {
  const html = `
    <div class="product-thumb"
     data-product-id="8115"
     data-product-price="₲ 7.700">
        <a href="https://www.superseis.com.py/product/290079-leche-entera">
            <img alt="Leche entera 1 litro" src="https://cdn.sd.com.py/ocs6/catalog/Products/x.jpg"/>
        </a>
        <a data-product-name="Leche entera La Fortuna 1 litro"
           href="https://www.superseis.com.py/product/290079-leche-entera">x</a>
    </div>`;
  const offers = parseSuperseisHtml(html);
  assert.equal(offers.length, 1);
  assert.equal(offers[0].price_gs, 7700);
  assert.match(offers[0].image_url, /cdn\.sd\.com\.py/);
});

test("parseStockHtml", () => {
  const html = `
<div class="product-item product4164">
  <a class="picture-link" href="/products/4164-leche.aspx">
    <img src="/images/thumbs/0161556_500.png" alt="leche"/>
    <img src="/App_Themes/Stock/images/prod-error.png"/>
  </a>
  <div class="prices">
    <span class="productPrice"><span class='price-gs'>Gs </span><span class='price-label'>  7.800</span></span>
  </div>
  <h2 class="product-title">
    <a class="product-title-link" href="https://stock.com.py/products/4164-leche.aspx">LECHE ENTERA 1L</a>
  </h2>
</div>`;
  const offers = parseStockHtml(html);
  assert.equal(offers.length, 1);
  assert.equal(offers[0].price_gs, 7800);
  assert.equal(offers[0].image_url, "https://stock.com.py/images/thumbs/0161556_500.png");
});

test("parseCasaRicaHtml", () => {
  const html2 = `
<div class="product">
  <a href="mi-lista" data-product_id="32999"></a>
  <a href="leche-entera-p32999" class="ecommercepro-LoopProduct-link">
    <img class="wp-post-image lazy" data-src="https://casarica.cdn1.dattamax.com/userfiles/images/productos/448/x.JPG" src="" alt=""/>
    <span class="price"><span class="amount">₲. 7.200</span></span>
    <h2 class="ecommercepro-loop-product__title">LECHE ENTERA 1 L</h2>
  </a>
</div>`;
  const offers = parseCasaRicaHtml(html2);
  assert.equal(offers.length, 1);
  assert.equal(offers[0].price_gs, 7200);
  assert.match(offers[0].image_url, /dattamax\.com/);
});

test("guessBrandAliasesFromTitle finds brand in title", () => {
  const aliases = guessBrandAliasesFromTitle("Coca Cola 2 litros");
  assert.ok(aliases.some((a) => /coca/i.test(a)));
  assert.equal(brandCompatible("Niko Cola 2L", aliases), false);
  assert.equal(brandCompatible("Coca-Cola 2 Litros", aliases), true);
});

test("pickBestOffer with guessed brand rejects other brands", () => {
  const aliases = guessBrandAliasesFromTitle("Mayonesa Hellmann's 500g");
  const best = pickBestOffer(
    "Mayonesa Hellmann's 500g",
    [
      { name: "Mayonesa Natura 500 gramos", price_gs: 12000 },
      { name: "Mayonesa Hellmanns 500g", price_gs: 18000 },
    ],
    0.4,
    aliases,
  );
  assert.ok(best);
  assert.match(best.name, /hellmann/i);
});

test("typeCompatible rejects wrong dairy form/flavor/line for Los Colonos yogur", () => {
  const q = "YOGUR LOS COLONOS HIPERPROTEICO FRUTOS ROJOS 190GR";
  assert.equal(typeCompatible(q, "BEBIDA LACTEA LOS COLONOS SABOR VAINILLA 140G"), false);
  assert.equal(typeCompatible(q, "FLAN SABOR VAINILLA LOS COLONOS 120GR POT"), false);
  assert.equal(
    typeCompatible(q, "Yogurt sin lactosa sabor arándano pote Los Colonos 190 ml"),
    false,
  );
  assert.equal(
    typeCompatible(q, "Yogurt Los Colonos Dietetico sabor Vainilla de 200 gr."),
    false,
  );
  assert.equal(
    typeCompatible(q, "Yogur Los Colonos Hiperproteico Frutos Rojos 190g"),
    true,
  );
});

test("guessBrandAliasesFromTitle finds Los Colonos", () => {
  const aliases = guessBrandAliasesFromTitle(
    "YOGUR LOS COLONOS HIPERPROTEICO FRUTOS ROJOS 190GR",
  );
  assert.ok(aliases.some((a) => /colonos/i.test(a)));
});

test("typeCompatible rejects Lactolanda vainilla vs Los Colonos arandano", () => {
  const q = "Yogurt Los Colonos Sin Lactosa Arandano de 190 gr.";
  const bad = "Yoghurt vainilla semidescremado sin lactosa Lactolanda 190 ml";
  assert.equal(typeCompatible(q, bad), false);
  const aliases = guessBrandAliasesFromTitle(q);
  assert.ok(aliases.some((a) => /colonos/i.test(a)));
  assert.equal(brandCompatible(bad, aliases), false);
  assert.equal(
    typeCompatible(q, "Yogurt Los Colonos Sin Lactosa Arandano 190 gr"),
    true,
  );
});

test("sizesCompatible allows yogur 190g ≈ 190ml", () => {
  assert.equal(
    sizesCompatible(
      "Yogur Los Colonos Hiperproteico Frutos Rojos 190GR",
      "Yogur Los Colonos Hiperproteico Frutos Rojos 190 ml",
    ),
    true,
  );
  assert.equal(
    sizesCompatible(
      "Yogur Los Colonos Hiperproteico Frutos Rojos 190GR",
      "Yogur Los Colonos Hiperproteico Frutos Rojos 140G",
    ),
    false,
  );
});

test("accepts Stock abbreviated S/LACT as sin lactosa same SKU", () => {
  const q = "Yogurt Los Colonos Sin Lactosa Arandano de 190 gr.";
  const stock = "YOGHURT S/LACT ARANDANO LOS COLONOS 190G";
  assert.equal(typeCompatible(q, stock), true);
  assert.equal(sizesCompatible(q, stock), true);
  assert.ok(matchScore(q, stock) >= 0.55);
});

test("typeCompatible rejects descremada for deslactosada milk seed", () => {
  const q = "LECHE UAT DESLACTOSADA LA SERENISIMA 1L BOT";
  assert.equal(typeCompatible(q, "Leche descremada uht la serenisima 1 L"), false);
  assert.equal(
    typeCompatible(q, "Leche descremada larga vida en botella La Serenísima 1 litro"),
    false,
  );
  assert.equal(
    typeCompatible(q, "LA SERENISIMA LECHE LA SEREN DESLACTOSADA 0% BT X 1 LT"),
    true,
  );
  assert.equal(
    typeCompatible(q, "LECHE LA SERENISIMA UAT DESLACTOSADA BOTELLA 1LT"),
    true,
  );
  assert.equal(
    typeCompatible(
      "Leche descremada uht la serenisima 1 L",
      "LECHE UAT DESLACTOSADA LA SERENISIMA 1L BOT",
    ),
    false,
  );
});
