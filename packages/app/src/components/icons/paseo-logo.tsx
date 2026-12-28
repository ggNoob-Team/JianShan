import Svg, { Circle, G, Path, Text as SvgText } from "react-native-svg";
import { withUnistyles } from "react-native-unistyles";
import type { Theme } from "@/styles/theme";

const foregroundColorMapping = (theme: Theme) => ({
  color: theme.colors.foreground,
});

export interface PaseoLogoProps {
  size?: number;
  color?: string;
}

export interface PaseoLockupProps {
  height?: number;
  color?: string;
}

const QIANDAOLAKE_MOUNTAIN_PATH =
  "M72 548L246 214C263 180 283 180 300 214L372 358L446 202C463 168 483 168 500 202L632 548C639 562 628 576 612 576H92C76 576 65 562 72 548Z";

export const QIANDAOLAKE_LOGO_SVG_MARKUP = `<svg xmlns="http://www.w3.org/2000/svg" width="700" height="700" viewBox="0 0 700 700"><circle cx="548" cy="164" r="46" fill="black"/><path d="${QIANDAOLAKE_MOUNTAIN_PATH}" fill="black"/></svg>`;

export const PASEO_LOCKUP_WIDTH = 580;
export const PASEO_LOCKUP_HEIGHT = 144;
export const PASEO_LOCKUP_STROKE_WIDTH = 12.49;

function MountainMark({ color }: { color: string }) {
  return (
    <G fill={color}>
      <Circle cx={548} cy={164} r={46} />
      <Path d={QIANDAOLAKE_MOUNTAIN_PATH} />
    </G>
  );
}

function PaseoLogoMark({ size = 64, color = "currentColor" }: PaseoLogoProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 700 700">
      <MountainMark color={color} />
    </Svg>
  );
}

function PaseoLockupMark({ height = 22, color = "currentColor" }: PaseoLockupProps) {
  const width = (PASEO_LOCKUP_WIDTH * height) / PASEO_LOCKUP_HEIGHT;
  return (
    <Svg width={width} height={height} viewBox={`0 0 ${PASEO_LOCKUP_WIDTH} ${PASEO_LOCKUP_HEIGHT}`}>
      {/* Align the left edge of the ink with the phone sidebar's lockup inset. */}
      <G transform="translate(-7 0) scale(0.206)">
        <MountainMark color={color} />
      </G>
      <SvgText x={142} y={95} fontSize={62} fontWeight="600" fill={color}>
        QianDaoLake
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

export function PaseoLockup({ height = 22, color }: PaseoLockupProps) {
  if (color !== undefined) {
    return <PaseoLockupMark height={height} color={color} />;
  }
  return <ThemedPaseoLockup height={height} />;
}
