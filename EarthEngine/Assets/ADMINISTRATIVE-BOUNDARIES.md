# Earth View administrative boundaries

Earth View adds two independent visual layers:
- Country border lines and country names.
- First-order state/province border lines and names, revealed when zoomed in.

## Data source
Natural Earth 1:10m Cultural Vectors, Admin 0 and Admin 1 line and label-point GeoJSON.
Natural Earth describes Admin 1 as more than 4,500 internal administrative divisions and notes that the theme is beta.
Source catalogue: https://www.naturalearthdata.com/downloads/10m-cultural-vectors/

## Offline behaviour
The four GeoJSON documents are fetched from the Natural Earth Vector GitHub GeoJSON distribution and cached in the browser Cache API after a successful online fetch. Once cached, they remain available offline on that device. The first successful download requires internet access. Cache name: `live-earth-boundaries-natural-earth-10m-v1`.

## Rendering
Linework is converted to Three.js LineSegments and parented to the existing Earth group. Labels are independent sprites placed using Natural Earth label-point coordinates. Country labels show at global scale; state/province lines and labels are enabled as the user zooms in. No filled polygons are rendered.

## Attribution
Natural Earth: https://www.naturalearthdata.com/
Natural Earth data is free for use in any type of project. Preserve attribution in project documentation.
