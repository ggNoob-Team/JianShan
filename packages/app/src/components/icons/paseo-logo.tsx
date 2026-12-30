import { useId } from "react";
import Svg, { Defs, G, LinearGradient, Path, Rect, Stop, Text as SvgText } from "react-native-svg";
import { withUnistyles } from "react-native-unistyles";
import lake from "../../../../../assets/brand/lake.json";
import type { Theme } from "@/styles/theme";

const foregroundColorMapping = (theme: Theme) => ({
  color: theme.colors.foreground,
});

export interface PaseoLogoProps {
  size?: number;
  color?: string;
}

export interface PaseoLockupProps {
  name: string;
  height?: number;
  color?: string;
}

export const QIANDAOLAKE_LOGO_SVG_MARKUP = `<svg xmlns="http://www.w3.org/2000/svg" width="700" height="700" viewBox="0 0 700 700">${lake.layers.map(({ path }) => `<path d="${path}"/>`).join("")}</svg>`;

const LOCKUP_HEIGHT = 144;

function LakeTile() {
  // SVG fill URLs share the page namespace on web, including when two sidebars coexist.
  const id = useId().replace(/[^a-zA-Z0-9]/g, "");
  return (
    <G>
      <Defs>
        {lake.layers.map(({ name, colors }) => (
          <LinearGradient key={name} id={`${id}-${name}`} x1="0%" y1="0%" x2="28%" y2="100%">
            <Stop offset="0%" stopColor={colors[0]} />
            <Stop offset="100%" stopColor={colors[1]} />
          </LinearGradient>
        ))}
      </Defs>
      <Rect width={700} height={700} rx={174} fill={lake.background} />
      <G transform="translate(35 35) scale(0.9)">
        {lake.layers.map(({ name, path }) => (
          <Path key={name} d={path} fill={`url(#${id}-${name})`} />
        ))}
      </G>
    </G>
  );
}

export function LakeAppIcon({ size }: { size: number }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 700 700">
      <LakeTile />
    </Svg>
  );
}

function PaseoLogoMark({ size = 64, color = "currentColor" }: PaseoLogoProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 700 700">
      {lake.layers.map(({ name, path }) => (
        <Path key={name} d={path} fill={color} />
      ))}
    </Svg>
  );
}

function PaseoLockupMark({ name, height = 22, color = "currentColor" }: PaseoLockupProps) {
  const compact = name.length <= 3;
  const viewWidth = compact ? 478 : 580;
  const width = (viewWidth * height) / LOCKUP_HEIGHT;
  return (
    <Svg width={width} height={height} viewBox={`0 0 ${viewWidth} ${LOCKUP_HEIGHT}`}>
      <G transform="scale(0.2057)">
        <LakeTile />
      </G>
      <SvgText
        x={176}
        y={compact ? 104 : 95}
        fontSize={compact ? 96 : 62}
        fontWeight="600"
        fill={color}
      >
        {name}
      </SvgText>
    </Svg>
  );
}

const ThemedPaseoLogo = withUnistyles(PaseoLogoMark, foregroundColorMapping);

const ThemedPaseoLockup = withUnistyles(PaseoLockupMark, foregroundColorMapping);

export function PaseoLogo({ size = 64, color }: PaseoLogoProps) {
  if (color !== undefined) {
    return <PaseoLogoMark size={size} color={color} />;
  }
  return <ThemedPaseoLogo size={size} />;
}

export function PaseoLockup({ name, height = 22, color }: PaseoLockupProps) {
  if (color !== undefined) {
    return <PaseoLockupMark name={name} height={height} color={color} />;
  }
  return <ThemedPaseoLockup name={name} height={height} />;
}
