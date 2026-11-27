# Offline geographic reference data

Static, public datasets used to place movement points into
country → region → city without any external geocoding service.
They contain no personal data.

| File | Source | License |
|---|---|---|
| `countries.geojson` | Natural Earth 1:50m Admin 0 – Countries (properties trimmed to ISO code + names, coordinates rounded to 3 decimals) | Public domain |
| `cities15000.tsv.gz` | GeoNames `cities15000` without city sections (PPLX) (name, lat, lon, country code, admin1 name from `admin1CodesASCII.txt`, population) | CC BY 4.0 — © GeoNames |

Regions are GeoNames first-level administrative divisions, resolved through the
nearest city (Natural Earth admin-1 polygons are too large to ship).

To refresh: download the upstream files and re-run the trimming snippet in the
commit that introduced this folder (keep the same columns and rounding).
