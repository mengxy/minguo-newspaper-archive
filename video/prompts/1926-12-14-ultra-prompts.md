# 1926-12-14 竖屏标杆样片 — Gemini Ultra (Flow / Veo) 提示词包

> **使用方式**：
> 1. 我们在 `video/public/assets/1926-12-14/stills/` 下已经为你生成了 4 张统一民国 35mm 胶片质感的**定妆首帧图**（9:16 竖屏）。
> 2. 打开 **Gemini Ultra → Flow / Veo**，选择 **9:16 竖屏 + Image-to-Video（图生视频）**，上传对应首帧图，粘贴下方的 **Veo 运镜 Prompt** 生成（5~8 秒即可，选最高画质档）。
> 3. 将生成的 4 个 `.mp4` 文件按下列文件名保存到 `video/public/assets/1926-12-14/veo/` 目录，然后运行：
>    ```bash
>    cd video && npm run render:final
>    ```
>    Remotion 会自动把首帧占位无缝切换成你的 Veo 电影级动态镜头并完成调色、音效与 3D 报纸混剪！

---

## 镜头 1：`veo_01_intro.mp4`（开篇 · 1926 冬晨铅字报馆）
- **对应首帧图**：`video/public/assets/1926-12-14/stills/still_01_intro.jpg`
- **目标保存路径**：`video/public/assets/1926-12-14/veo/veo_01_intro.mp4`
- **Veo 运镜 Prompt**：
```text
Slow cinematic dolly-in through a dimly lit 1926 Republican China newspaper printing workshop on a freezing winter dawn. Heavy iron rotary printing press rollers turning steadily, fresh blank newsprint sheets gliding through warm amber tungsten lamp light and drifting dust motes. Subtle handheld 35mm documentary film grain, muted archival warm sepia and slate shadows, shallow depth of field, atmospheric steam from a cold window. No readable text, no modern objects.
```

---

## 镜头 2：`veo_02_hayama.mp4`（第一幕 · 1926 冬日本叶山行宫雨雾车队）
- **对应首帧图**：`video/public/assets/1926-12-14/stills/still_02_hayama.jpg`
- **目标保存路径**：`video/public/assets/1926-12-14/veo/veo_02_hayama.mp4`
- **Veo 运镜 Prompt**：
```text
Cinematic slow tracking shot on an overcast rainy winter afternoon in December 1926, coastal road near Hayama, Japan. A convoy of vintage 1920s black official sedans driving urgently along a wet pine-lined avenue toward a traditional wooden imperial villa gate in thick coastal mist. Soft rain falling on dark asphalt, headlights cutting through cold grey fog, somber BBC historical documentary cinematography, 35mm film grain, natural muted tones. No text, no signage.
```

---

## 镜头 3：`veo_03_shanghai_bank.mp4`（第三幕 · 1926 上海江西路银行门前兑钞长队）
- **对应首帧图**：`video/public/assets/1926-12-14/stills/still_03_shanghai_bank.jpg`
- **目标保存路径**：`video/public/assets/1926-12-14/veo/veo_03_shanghai_bank.mp4`
- **Veo 运镜 Prompt**：
```text
Slow atmospheric push-in on a cold overcast December morning in 1926 Shanghai, Jiangxi Road outside a grand neoclassical granite European bank building. Ordinary citizens in 1920s wool overcoats, padded cotton changshan gowns, and fedora hats standing quietly in a long anxious queue along the stone steps, breath visible in the winter air, dry leaves drifting across wet cobblestones. Authentic 35mm archival documentary film texture, natural desaturated winter palette, realistic subtle crowd movement. No readable Chinese or English text on signs.
```

---

## 镜头 4：`veo_04_shanghai_street.mp4`（第四幕 · 1926 上海傍晚电车与冬夜市井）
- **对应首帧图**：`video/public/assets/1926-12-14/stills/still_04_shanghai_street.jpg`
- **目标保存路径**：`video/public/assets/1926-12-14/veo/veo_04_shanghai_street.mp4`
- **Veo 运镜 Prompt**：
```text
Gentle cinematic slow pan at twilight in December 1926 Shanghai street. A vintage wooden tram glides smoothly along steel tracks through light winter mist, warm golden glow spilling from traditional shopfronts and streetlamps onto wet pavement, silhouettes of pedestrians in long coats and rickshaws passing calmly in the foreground. Rich 35mm documentary film grain, nostalgic amber and deep indigo twilight contrast, poetic realistic motion. No readable text or modern vehicles.
```
