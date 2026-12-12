# world.geojson

今天的国界：[Natural Earth](https://www.naturalearthdata.com/) 1:10m admin-0 countries 的**中国视角版**
（`ne_10m_admin_0_countries_chn.geojson`，Public domain），台湾、香港、澳门、黄岩岛并入中国，藏南、阿克赛钦按中国划界。

由 `make-world.py` 生成：简化到约 0.02°（Douglas–Peucker）、坐标三位小数、只留外环；
每个国家一条 feature，`properties` = `key`（小写 ISO 两字码，同码的海外领地用三字码）/ `a3` / `name` / `zh`（简短中文名）/ `label`（标注点）。

```sh
curl -LO https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/ne_10m_admin_0_countries_chn.geojson
python3 kits/world-map/data/make-world.py ne_10m_admin_0_countries_chn.geojson kits/world-map/data/world.geojson
```

历史疆域不放在这里：`cut.mjs <年份>` 现下 [historical-basemaps](https://github.com/aourednik/historical-basemaps)（GPL-3.0）到 `~/.cache/world-map/`，裁好的文件只放进用它的项目。
