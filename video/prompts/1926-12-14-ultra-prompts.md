# 1926-12-14 竖屏标杆样片（V3 民生头条版）— Gemini Ultra (Flow / Veo) 提示词包

> **使用方式**：
> 1. 下载验收页右侧的 4 张 2K 9:16 民国 35mm 胶片**定妆首帧图**（位于 `video/public/assets/1926-12-14/stills/`）。
> 2. 打开 **Gemini Ultra → Flow / Veo**，选 **9:16 竖屏 + Image-to-Video（图生视频）**，上传首帧图并粘贴对应 Prompt。
> 3. 将生成的 4 个 `.mp4` 保存到 `video/public/assets/1926-12-14/veo/` 目录，运行 `cd video && npm run render:final` 即可自动替换首帧占位、导出电影级终版。

---

## 镜头 1：`veo_01_lottery.mp4`（开篇头条 · 1926 冬夜街头彩票摊抽金表）
- **首帧图**：`still_v3_01_lottery.jpg`
- **Veo 运镜 Prompt**：
```text
Slow cinematic push-in on a cold December 1926 Republican China winter night outside a bustling street lottery booth lit by a warm amber bare tungsten bulb. A clerk in a padded cotton changshan gown hands a paper ticket across a wooden counter to a young citizen holding a single silver coin, glowing glass display case showing a vintage gold wristwatch and gold bangles, breath mist rising in freezing air, wet cobblestones reflecting warm lantern light. Subtle handheld 35mm documentary film grain, rich amber and slate indigo tones. Strictly no readable text or signage.
```

## 镜头 2：`veo_02_shanghai_bank.mp4`（沪上钱袋 · 1926 上海江西路银行兑钞长队）
- **首帧图**：`still_03_shanghai_bank.jpg`
- **Veo 运镜 Prompt**：
```text
Slow atmospheric push-in on a cold overcast December morning in 1926 Shanghai, Jiangxi Road outside a grand neoclassical granite European bank building. Ordinary citizens in 1920s wool overcoats, padded cotton changshan gowns, and fedora hats standing quietly in a long anxious queue along wet stone steps, breath visible in winter air, dry leaves drifting across wet cobblestones. Authentic 35mm archival documentary film texture, desaturated winter palette. Strictly no readable text on signs.
```

## 镜头 3：`veo_03_cinema.mp4`（冬夜消遣 · 1926 上海老电影院门前）
- **首帧图**：`still_v3_03_cinema.jpg`
- **Veo 运镜 Prompt**：
```text
Gentle cinematic slow tracking shot on a December 1926 Shanghai winter evening outside a classic Art Deco neighborhood cinema. Warm golden marquee tungsten bulbs glowing in winter mist, a modest crowd in 1920s wool coats, scarves, felt hats and qipao queueing calmly at a brass ticket window, a rickshaw waiting on wet cobblestones, subtle poetic motion. Rich 35mm documentary film grain, nostalgic amber and deep indigo twilight contrast. Strictly no readable text or modern vehicles.
```

## 镜头 4：`veo_04_hayama.mp4`（重磅时局 · 1926 冬日本叶山行宫雨雾车队）
- **首帧图**：`still_02_hayama.jpg`
- **Veo 运镜 Prompt**：
```text
Cinematic slow tracking shot on an overcast rainy winter afternoon in December 1926, coastal pine-lined road near Hayama, Japan. A convoy of vintage 1920s black official sedans driving urgently along wet dark asphalt toward a traditional wooden imperial villa gate in thick coastal mist. Soft rain falling, warm headlights cutting through cold grey fog, somber BBC historical documentary cinematography, 35mm film grain. Strictly no text or signage.
```
