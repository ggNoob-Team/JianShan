# 千岛湖 / QianDaoLake

<img src="./qiandaolake.svg" alt="千岛湖" width="128" height="128">

## 设计理念

千岛湖的标志取意于「一湖连千岛」。湖面上的岛屿各自独立，又由同一片水域相连。它对应着千岛湖的工作方式：多个 AI 智能体可以在各自的工作区里独立运行，也可以通过同一个工作台协作。

- **青绿群岛**：两座岛屿前后错落，用简洁的轮廓表现千岛湖群山叠翠的景色，也象征各有专长的智能体。
- **蓝色湖浪**：流动的水面连接群岛，象征设备、工作区与智能体之间的信息流动。浪尾向右下方延伸，勾出英文名 QianDaoLake 首字母 **Q** 的尾笔。
- **金色朝阳**：一轮暖阳从群岛上方升起，象征创造力和新的可能。
- **深蓝底色**：取自深邃的湖水，衬托明亮的岛屿与朝阳，让自然景观带有科技感。

岛屿、湖浪与朝阳之间的留白如同蜿蜒的水道。即使缩小到浏览器标签页，或在通知栏中以单色显示，仍能辨认出群岛与湖浪的轮廓。

## Brand assets

Edit [lake.json](lake.json) for the mark. The two islands, water and sun must stay separate: the channels between them carry the silhouette when Android or a theme removes the colors. The lower-right wave forms the tail of the Q.

Run `node assets/brand/build.mjs` from the repository root after changing the mark. Commit the generated assets with the source. Native builds and static sites consume their own copies without running this step. The two `og-image` social cards include screenshots; refresh those separately. The `paseo` filenames in `marks/` and `lockups/` preserve existing embeds.

Use the full-color tile for launchers and headers. Use the single-color paths for notifications, themed glyphs and masks. Keep localized names as text next to the mark. The English outlined lockups use the bundled Plus Jakarta Sans SemiBold under the [SIL Open Font License](fonts/OFL.txt).

Keep the Android adaptive layers inside the 66/108 safe circle and maskable web artwork inside the 80% circle. Check the Q tail first. iOS, HarmonyOS and Android legacy icons need opaque, full-bleed squares; only unmasked surfaces get baked corners. Bump `STAMP_CACHE_VERSION` in `packages/desktop/src/features/stamped-icon.ts` when the desktop artwork changes.
