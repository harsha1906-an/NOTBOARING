import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

interface Props {
  children: React.ReactNode;
  fallbackLabel?: string;
}

interface State {
  hasError: boolean;
}

/**
 * Prevents transient native GL or Skia view errors from terminating the entire camera app.
 */
export class HardwareErrorBoundary extends React.Component<Props, State> {
  state: State = { hasError: false };

  static getDerivedStateFromError(): State {
    return { hasError: true };
  }

  componentDidCatch(error: Error): void {
    console.warn('Hardware view recovery triggered:', error.message);
  }

  render(): React.ReactNode {
    if (this.state.hasError) {
      return (
        <View style={styles.fallback}>
          <Text style={styles.title}>{this.props.fallbackLabel ?? 'Hardware Reset'}</Text>
          <Pressable
            style={styles.retryBtn}
            onPress={() => this.setState({ hasError: false })}
          >
            <Text style={styles.retryText}>Tap to Recover</Text>
          </Pressable>
        </View>
      );
    }
    return this.props.children;
  }
}

const styles = StyleSheet.create({
  fallback: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#121318',
    borderRadius: 16,
    padding: 12,
    gap: 8,
  },
  title: {
    color: '#F4F4F5',
    fontSize: 12,
    fontWeight: '800',
  },
  retryBtn: {
    backgroundColor: '#C92A37',
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 999,
  },
  retryText: {
    color: '#FFFFFF',
    fontSize: 11,
    fontWeight: '800',
  },
});
