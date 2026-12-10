import { geoCentroid } from "d3-geo";
import Globe, { type GlobeInstance } from "globe.gl";
import isoCountries from "i18n-iso-countries";
import enLocale from "i18n-iso-countries/langs/en.json";
import zhLocale from "i18n-iso-countries/langs/zh.json";
import { feature } from "topojson-client";
import type { Feature, FeatureCollection, MultiPolygon, Polygon } from "geojson";
import type { GeometryCollection, Topology } from "topojson-specification";
import type { MeshPhongMaterial } from "three";
import countriesTopology from "world-atlas/countries-110m.json";

export interface CustomerMapRecord {
  id: string;
  company: string;
  country: string;
  contact: string;
  ownerName?: string;
  grade?: "A" | "B" | "C" | "D";
  health: number;
  stage: string;
  amount: number;
  pipelineStage?: string;
  pipelineAmount?: number;
  activeDealCount?: number;
  hasWonDeal?: boolean;
  wonDealCount?: number;
}

export interface CustomerMapRegion {
  id: string;
  name: string;
  center: { lat: number; lng: number };
  customers: CustomerMapRecord[];
}

export interface CustomerMapController {
  update(customers: CustomerMapRecord[]): void;
  resize(): void;
  reset(): void;
  focusCountry(country: string): boolean;
  setActive(active: boolean): void;
  destroy(): void;
}

interface CustomerMapOptions {
  host: HTMLElement;
  customers: CustomerMapRecord[];
  onRegionSelect(region: CustomerMapRegion | null): void;
}

type CountryProperties = { name?: string };
type CountryFeature = Feature<Polygon | MultiPolygon, CountryProperties>;
type CountryTopology = Topology<{ countries: GeometryCollection<CountryProperties> }>;

interface CountryPoint {
  id: string;
  name: string;
  lat: number;
  lng: number;
  customers: CustomerMapRecord[];
}

interface CountryLabelPoint {
  id: string;
  name: string;
  lat: number;
  lng: number;
}

isoCountries.registerLocale(zhLocale);
isoCountries.registerLocale(enLocale);

const countryAliases: Record<string, string> = {
  "中国大陆": "CN",
  "中国香港": "HK",
  "中国澳门": "MO",
  "中国台湾": "CN",
  "香港": "HK",
  "澳门": "MO",
  "台湾": "CN",
  "美国": "US",
  "英国": "GB",
  "德国": "DE",
  "法国": "FR",
  "瑞典": "SE",
  "日本": "JP",
  "韩国": "KR",
  "新加坡": "SG",
  "阿联酋": "AE",
  "越南": "VN",
  "泰国": "TH",
  "马来西亚": "MY",
  "印度尼西亚": "ID",
  "俄罗斯": "RU",
  "捷克": "CZ",
  "荷兰": "NL",
  "西班牙": "ES",
  "意大利": "IT",
  "加拿大": "CA",
  "墨西哥": "MX",
  "巴西": "BR",
  "澳大利亚": "AU",
  "新西兰": "NZ",
  "南非": "ZA",
  "沙特": "SA",
  "沙特阿拉伯": "SA",
  "土耳其": "TR",
  "TW": "CN",
  "UK": "GB",
  "UAE": "AE"
};

const CHINA_NUMERIC_ID = "156";
const TAIWAN_SOURCE_NUMERIC_ID = "158";
const mapColors = {
  background: "#d8e9ef",
  land: "#d9e2d5",
  marketLow: "#a9cdc0",
  marketMedium: "#76b39f",
  marketHigh: "#4b917c",
  marketPoint: "#237b68",
  wonLow: "#e6c373",
  wonMedium: "#d49a3a",
  wonHigh: "#b45309",
  won: "#c4872d",
  selected: "#d9aa50",
  atmosphere: "#8db7c6"
};

export type SalesFlagShape = "pennant" | "triangle" | "swallowtail" | "diamond" | "banner";

const SALES_FLAG_PALETTE: Array<{ color: string; shape: SalesFlagShape; label: string }> = [
  { color: "#0f766e", shape: "pennant", label: "松石旗" },
  { color: "#b45309", shape: "triangle", label: "琥珀旗" },
  { color: "#2563eb", shape: "swallowtail", label: "钴蓝旗" },
  { color: "#be123c", shape: "diamond", label: "绯红旗" },
  { color: "#7c3aed", shape: "banner", label: "紫罗兰旗" },
  { color: "#0369a1", shape: "pennant", label: "靛青旗" },
  { color: "#15803d", shape: "triangle", label: "森绿旗" },
  { color: "#c2410c", shape: "swallowtail", label: "焦糖旗" }
];

export function ownerFlagStyle(ownerName: string) {
  const key = (ownerName || "未分配").trim();
  let hash = 0;
  for (let i = 0; i < key.length; i += 1) {
    hash = ((hash << 5) - hash + key.charCodeAt(i)) | 0;
  }
  return SALES_FLAG_PALETTE[Math.abs(hash) % SALES_FLAG_PALETTE.length];
}

export function renderSalesFlagSvg(ownerName: string, size = 16) {
  const { color, shape } = ownerFlagStyle(ownerName);
  const flagPath = shape === "triangle"
    ? `<polygon points="6,3 20,8 6,13" fill="${color}"/>`
    : shape === "swallowtail"
      ? `<polygon points="6,3 20,3 16,8 20,13 6,13" fill="${color}"/>`
      : shape === "diamond"
        ? `<polygon points="6,8 13,3 20,8 13,13" fill="${color}"/>`
        : shape === "banner"
          ? `<rect x="6" y="3" width="13" height="9" rx="2" fill="${color}"/>`
          : `<path d="M6 3h13l-2.5 5L19 13H6z" fill="${color}"/>`;
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" aria-hidden="true" style="flex-shrink:0;vertical-align:middle;"><path d="M5 2v20" stroke="#1e293b" stroke-width="2" stroke-linecap="round"/>${flagPath}</svg>`;
}

function dominantWonOwner(customers: CustomerMapRecord[]) {
  const counts = new Map<string, { owner: string; deals: number; amount: number }>();
  for (const customer of customers) {
    if (!customer.hasWonDeal && !(customer.wonDealCount && customer.wonDealCount > 0)) continue;
    const owner = (customer.ownerName || "未分配").trim();
    const entry = counts.get(owner) || { owner, deals: 0, amount: 0 };
    entry.deals += Math.max(1, Number(customer.wonDealCount || 1));
    entry.amount += Number(customer.amount || 0);
    counts.set(owner, entry);
  }
  const ranked = Array.from(counts.values()).sort((a, b) => b.deals - a.deals || b.amount - a.amount);
  return ranked[0] || null;
}

function numericCountryCode(rawCountry: string) {
  const country = rawCountry.trim();
  if (!country) return "";
  const alias = countryAliases[country] || countryAliases[country.toUpperCase()];
  const alpha2 = alias
    || (/^[a-z]{2}$/i.test(country) ? country.toUpperCase() : "")
    || isoCountries.getAlpha2Code(country, "zh")
    || isoCountries.getAlpha2Code(country, "en")
    || (/^[a-z]{3}$/i.test(country) ? isoCountries.alpha3ToAlpha2(country.toUpperCase()) : "");
  const numeric = alpha2 ? isoCountries.alpha2ToNumeric(alpha2) : undefined;
  const normalized = numeric ? String(numeric).padStart(3, "0") : "";
  return normalized === TAIWAN_SOURCE_NUMERIC_ID ? CHINA_NUMERIC_ID : normalized;
}

function labelNode(title: string, detail: string) {
  const node = document.createElement("div");
  node.className = "customer-map-tooltip";
  const strong = document.createElement("strong");
  const span = document.createElement("span");
  strong.textContent = title;
  span.textContent = detail;
  node.append(strong, span);
  return node;
}

function sourceCountryId(item: CountryFeature) {
  return String(item.id || "").padStart(3, "0");
}

function countryId(item: CountryFeature) {
  const id = sourceCountryId(item);
  return id === TAIWAN_SOURCE_NUMERIC_ID ? CHINA_NUMERIC_ID : id;
}

function countryDisplayName(item: CountryFeature) {
  const id = countryId(item);
  if (id === CHINA_NUMERIC_ID) return "中国";
  const alpha2 = isoCountries.numericToAlpha2(Number(id));
  return (alpha2 && isoCountries.getName(alpha2, "zh")) || item.properties?.name || "";
}

function countryCenter(item: CountryFeature) {
  const [lng, lat] = geoCentroid(item);
  return { lat, lng };
}

export function createCustomerMap(options: CustomerMapOptions): CustomerMapController {
  const topology = countriesTopology as unknown as CountryTopology;
  const countryCollection = feature(topology, topology.objects.countries) as unknown as FeatureCollection<Polygon | MultiPolygon, CountryProperties>;
  const countryFeatures = countryCollection.features as CountryFeature[];
  const featureById = new Map<string, CountryFeature>();
  countryFeatures.forEach((item) => {
    const id = countryId(item);
    if (!featureById.has(id) || sourceCountryId(item) === id) featureById.set(id, item);
  });
  const countryLabelPoints: CountryLabelPoint[] = Array.from(featureById.entries())
    .map(([id, item]) => ({ id, name: countryDisplayName(item), ...countryCenter(item) }))
    .filter((item) => item.name);
  let customersByCountry = new Map<string, CustomerMapRecord[]>();
  let points: CountryPoint[] = [];
  let selectedCountryId = "";
  let hoveredCountryId = "";
  let active = true;
  let resumeTimer = 0;

  const globe: GlobeInstance = new Globe(options.host, { animateIn: false, waitForGlobeReady: true })
    .backgroundColor(mapColors.background)
    .showAtmosphere(true)
    .atmosphereColor(mapColors.atmosphere)
    .atmosphereAltitude(0.14)
    .showGraticules(false)
    .polygonsData(countryFeatures)
    .polygonStrokeColor(() => "rgba(92, 119, 119, .58)")
    .polygonSideColor(() => "rgba(111, 145, 145, .28)")
    .polygonCapCurvatureResolution(3)
    .polygonsTransitionDuration(240)
    .pointAltitude((item) => 0.035 + Math.min((item as CountryPoint).customers.length, 12) * 0.004)
    .pointRadius((item) => 0.19 + Math.min((item as CountryPoint).customers.length, 12) * 0.018)
    .pointResolution(18)
    .pointColor((item) => {
      const winner = dominantWonOwner((item as CountryPoint).customers);
      return winner ? ownerFlagStyle(winner.owner).color : mapColors.marketPoint;
    })
    .pointLabel((item) => {
      const point = item as CountryPoint;
      const winner = dominantWonOwner(point.customers);
      const detail = winner
        ? `${point.customers.length} 家客户 · 主力插旗：${winner.owner}（${winner.deals} 单）`
        : `${point.customers.length} 家客户`;
      return labelNode(point.name, detail);
    })
    .htmlElementsData(countryLabelPoints)
    .htmlLat((item) => (item as { lat: number }).lat)
    .htmlLng((item) => (item as { lng: number }).lng)
    .htmlAltitude((item) => ((item as { kind?: string }).kind === "flag" ? 0.065 : 0.018))
    .htmlTransitionDuration(0)
    .htmlElement((item) => {
      const data = item as CountryLabelPoint & { kind?: string; ownerName?: string; wonCount?: number; countryId?: string };
      if (data.kind === "flag" && data.ownerName) {
        const pin = document.createElement("button");
        pin.type = "button";
        pin.className = "customer-map-flag-pin";
        pin.title = `${data.name} · ${data.ownerName} 已成交 ${data.wonCount || 1} 单`;
        pin.style.cssText = "display:inline-flex;align-items:center;gap:3px;padding:2px 6px;border-radius:999px;border:1px solid rgba(15,23,42,.16);background:rgba(255,255,255,.94);color:#0f172a;font-size:11px;font-weight:600;box-shadow:0 3px 10px rgba(15,23,42,.18);cursor:pointer;pointer-events:auto;white-space:nowrap;transform:translate(-50%,-100%);";
        pin.innerHTML = `${renderSalesFlagSvg(data.ownerName, 14)}<span>${data.ownerName}${data.wonCount && data.wonCount > 1 ? ` ×${data.wonCount}` : ""}</span>`;
        pin.addEventListener("click", (event) => {
          event.stopPropagation();
          const featureItem = featureById.get(data.countryId || data.id);
          if (featureItem) selectCountry(featureItem);
        });
        return pin;
      }
      const node = document.createElement("div");
      node.className = "customer-map-country-label";
      node.textContent = data.name;
      return node;
    })
    .polygonLabel((item) => {
      const country = item as CountryFeature;
      const group = customersByCountry.get(countryId(country)) || [];
      return labelNode(countryDisplayName(country), group.length ? `${group.length} 家客户` : "暂无客户");
    })
    .onPolygonHover((item) => {
      hoveredCountryId = item ? countryId(item as CountryFeature) : "";
      applyPolygonStyle();
    })
    .onPolygonClick((item) => selectCountry(item as CountryFeature))
    .onPointClick((item) => {
      const country = featureById.get((item as CountryPoint).id);
      if (country) selectCountry(country);
    });

  const globeMaterial = globe.globeMaterial() as MeshPhongMaterial;
  globeMaterial.color.set("#b6d1d9");
  globeMaterial.emissive.set("#8daeb8");
  globeMaterial.emissiveIntensity = 0.22;
  globeMaterial.opacity = 1;
  globeMaterial.transparent = false;
  globeMaterial.shininess = 2;

  const controls = globe.controls();
  controls.enableDamping = true;
  controls.dampingFactor = 0.08;
  controls.autoRotateSpeed = 0.42;
  controls.autoRotate = !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  globe.pointOfView({ lat: 18, lng: 20, altitude: 2.15 }, 0);

  function updateCountryLabelVisibility() {
    const zoomedIn = globe.pointOfView().altitude < 1.78;
    options.host.querySelectorAll<HTMLElement>(".customer-map-country-label").forEach((label) => {
      label.classList.toggle("is-visible", zoomedIn);
    });
  }

  controls.addEventListener("change", updateCountryLabelVisibility);
  window.setTimeout(updateCountryLabelVisibility, 0);

  function polygonColor(item: CountryFeature) {
    const id = countryId(item);
    if (id === selectedCountryId) return mapColors.selected;
    if (id === hoveredCountryId) return customersByCountry.has(id) ? "rgba(89, 229, 184, .72)" : "rgba(255, 255, 255, .16)";
    const group = customersByCountry.get(id) || [];
    const wonCount = group.filter((c) => c.hasWonDeal || (c.wonDealCount && c.wonDealCount > 0)).length;
    if (wonCount >= 5) return mapColors.wonHigh;
    if (wonCount >= 2) return mapColors.wonMedium;
    if (wonCount >= 1) return mapColors.wonLow;
    const count = group.length;
    if (count >= 8) return mapColors.marketHigh;
    if (count >= 4) return mapColors.marketMedium;
    if (count > 0) return mapColors.marketLow;
    return mapColors.land;
  }

  function polygonStroke(item: CountryFeature) {
    return countryId(item) === selectedCountryId ? "rgba(105, 75, 22, .95)" : "rgba(92, 119, 119, .58)";
  }

  function polygonAltitude(item: CountryFeature) {
    const id = countryId(item);
    if (id === selectedCountryId) return 0.024;
    if (id === hoveredCountryId) return 0.012;
    return customersByCountry.has(id) ? 0.007 : 0.002;
  }

  function applyPolygonStyle() {
    globe
      .polygonCapColor((item) => polygonColor(item as CountryFeature))
      .polygonStrokeColor((item) => polygonStroke(item as CountryFeature))
      .polygonAltitude((item) => polygonAltitude(item as CountryFeature));
  }

  function selectCountry(country: CountryFeature) {
    selectedCountryId = countryId(country);
    controls.autoRotate = false;
    window.clearTimeout(resumeTimer);
    applyPolygonStyle();
    const center = countryCenter(country);
    globe.pointOfView({ ...center, altitude: 1.48 }, 720);
    window.setTimeout(updateCountryLabelVisibility, 760);
    options.onRegionSelect({
      id: selectedCountryId,
      name: countryDisplayName(country),
      center,
      customers: customersByCountry.get(selectedCountryId) || []
    });
  }

  function update(customers: CustomerMapRecord[]) {
    customersByCountry = new Map();
    customers.forEach((customer) => {
      const id = numericCountryCode(customer.country);
      if (!id || !featureById.has(id)) return;
      const group = customersByCountry.get(id) || [];
      group.push(customer);
      customersByCountry.set(id, group);
    });
    points = Array.from(customersByCountry.entries()).map(([id, group]) => {
      const country = featureById.get(id)!;
      const center = countryCenter(country);
      return {
        id,
        name: id === CHINA_NUMERIC_ID ? "中国" : group[0]?.country || countryDisplayName(country),
        ...center,
        customers: group
      };
    });
    globe.pointsData(points);
    const flagPins = points
      .map((point) => {
        const winner = dominantWonOwner(point.customers);
        if (!winner) return null;
        return {
          id: `flag_${point.id}`,
          countryId: point.id,
          name: point.name,
          lat: point.lat,
          lng: point.lng,
          kind: "flag",
          ownerName: winner.owner,
          wonCount: winner.deals
        };
      })
      .filter((item): item is NonNullable<typeof item> => Boolean(item));
    globe.htmlElementsData([...countryLabelPoints, ...flagPins]);
    if (selectedCountryId) {
      const selected = featureById.get(selectedCountryId);
      if (!selected || !customersByCountry.has(selectedCountryId)) {
        selectedCountryId = "";
        options.onRegionSelect(null);
      } else if (selected) {
        const center = countryCenter(selected);
        options.onRegionSelect({
          id: selectedCountryId,
          name: countryDisplayName(selected),
          center,
          customers: customersByCountry.get(selectedCountryId) || []
        });
      }
    }
    applyPolygonStyle();
  }

  function resize() {
    const width = Math.max(320, options.host.clientWidth);
    const height = Math.max(420, options.host.clientHeight);
    globe.width(width).height(height);
  }

  function reset() {
    selectedCountryId = "";
    applyPolygonStyle();
    options.onRegionSelect(null);
    globe.pointOfView({ lat: 18, lng: 20, altitude: 2.15 }, 720);
    window.setTimeout(updateCountryLabelVisibility, 760);
    if (active && !window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      resumeTimer = window.setTimeout(() => { controls.autoRotate = true; }, 800);
    }
  }

  function pauseForInteraction() {
    controls.autoRotate = false;
    window.clearTimeout(resumeTimer);
  }

  function resumeAfterInteraction() {
    window.clearTimeout(resumeTimer);
    if (!active || selectedCountryId || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    resumeTimer = window.setTimeout(() => { controls.autoRotate = true; }, 4500);
  }

  function onVisibilityChange() {
    if (document.hidden || !active) controls.autoRotate = false;
    else resumeAfterInteraction();
  }

  options.host.addEventListener("pointerdown", pauseForInteraction);
  options.host.addEventListener("pointerup", resumeAfterInteraction);
  options.host.addEventListener("wheel", resumeAfterInteraction, { passive: true });
  document.addEventListener("visibilitychange", onVisibilityChange);
  const resizeObserver = new ResizeObserver(resize);
  resizeObserver.observe(options.host);
  update(options.customers);
  resize();

  return {
    update,
    resize,
    reset,
    focusCountry(country) {
      const item = featureById.get(numericCountryCode(country));
      if (!item) return false;
      selectCountry(item);
      return true;
    },
    setActive(nextActive) {
      active = nextActive;
      if (!active) controls.autoRotate = false;
      else {
        resize();
        resumeAfterInteraction();
      }
    },
    destroy() {
      window.clearTimeout(resumeTimer);
      resizeObserver.disconnect();
      document.removeEventListener("visibilitychange", onVisibilityChange);
      controls.removeEventListener("change", updateCountryLabelVisibility);
      options.host.removeEventListener("pointerdown", pauseForInteraction);
      options.host.removeEventListener("pointerup", resumeAfterInteraction);
      options.host.removeEventListener("wheel", resumeAfterInteraction);
      globe._destructor();
    }
  };
}
