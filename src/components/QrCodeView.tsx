import React, { useMemo } from 'react';
import { View } from 'react-native';
import Svg, { Rect } from 'react-native-svg';
import { generateQrMatrix } from '@/utils/qrMatrix';

interface QrCodeViewProps {
  value: string;
  size?: number;
  darkColor?: string;
  lightColor?: string;
}

export function QrCodeView({
  value,
  size = 176,
  darkColor = '#111216',
  lightColor = '#FFFFFF',
}: QrCodeViewProps) {
  const matrix = useMemo(() => generateQrMatrix(value), [value]);
  const count = matrix.length;
  const quietZone = 2;
  const totalUnits = count + quietZone * 2;
  const cell = size / totalUnits;

  return (
    <View
      style={{
        width: size,
        height: size,
        backgroundColor: lightColor,
        borderRadius: 12,
        overflow: 'hidden',
      }}
    >
      <Svg width={size} height={size} viewBox={`0 0 ${size} ${size}`}>
        <Rect x={0} y={0} width={size} height={size} fill={lightColor} />
        {matrix.map((row, r) =>
          row.map((on, c) =>
            on ? (
              <Rect
                key={`${r}-${c}`}
                x={(c + quietZone) * cell}
                y={(r + quietZone) * cell}
                width={Math.ceil(cell)}
                height={Math.ceil(cell)}
                fill={darkColor}
              />
            ) : null,
          ),
        )}
      </Svg>
    </View>
  );
}
