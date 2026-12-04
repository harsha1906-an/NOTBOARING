// Mono 44.1kHz PCM16 trimmed from user ElevenLabs pop SFX (20ms..98ms, cosine faded)
const VERNIER_POP_PCM16_B64 = [
  'AAAAAAAAAAAAAAAAAQACAAMABAAFAAYACwAQABQAFAARAA8AEgAWABgAFQAPAAoACQAJAAMA9P/g/8//xP+4/6b/jf95/3P/',
  'ev9//3j/ZP9P/0j/Vv9z/5P/rP+7/8r/4/8FACMANwBFAFgAdgCXALEAvQC+ALcAqwCZAHwASwAKANL/vP/I/9H/sP9d/wD/',
  'w/6s/pv+cf40/gP+//0t/nL+pv67/sv++/5Q/6f/3/8DAEYAxgBeAcUB2wHHAcoB+wE8AmICXwJEAiYCCQLmAbkBdwEZAacA',
  'PQDs/6T/UP/3/rz+pP6P/lb++f2c/V/9U/1r/Zj9yv3s/fj9Cf5E/qX+BP80/zr/SP+P//7/UgBpAGUAbwCOALkA7gAUARsB',
  'GQEnAUkBYwFIAfIAkgBgAE0AJgDm/7n/tv/M/+D/4//Z/8//yP+9/7r/z////zwAeACrANkACgE2AU4BUgFJAUMBWAGaAfEB',
  'IQIUAucBwQGtAaABhAFcATgBIgEUAQkB9QC7AGIAEgDf/7f/jf9l/zr/Hv8k/zX/I//y/s3+vf7J/vf+Mf9U/2T/a/92/57/',
  '5f8QAPf/2P/7/0IAawBtAEcABADC/5f/gP9v/1P/G//q/vD+Bf/Y/nv+QP5D/ln+av5m/kD+Gv4o/lr+g/6b/o3+UP4Z/if+',
  'cv7T/hL/Mv9e/6P/7/8pAE8AeQCyAO0AIgFOAW8BngHdASMCeQK1AqYCfgKIArwC3QLNAr8CwQKgAnECXgJFAgoCygGGATwB',
  '3wBwABQA5v/k/wAAFADq/5v/dv+I/7n/BwBKAG4AnQDRAPQARQGmAcUB3wEvAmMCUwJNAqUCDgP+Ar4CpAJTAtYBkAFaAfQA',
  'gQAcAKL/Av+Z/pT+h/5k/j3+p/3u/OL8Uv2k/ZP9Qf1X/Qj+n/6Y/hz+0P1A/hn/z/9OAKcA/gB9ARsCwgJFA3gDWAP+As0C',
  'CQNVA2oDOQO8AlUCOgITAokBeACA/6T/TQA7AKH/Ef+w/r/+A//a/kj+Gf6S/tb+sP79/mv/Mv8y/ywAHQH2ADQAHADBADcB',
  'XwGLAWcB4ACLANkAfQGMAacAcv+k/kD+1P1B/cD8R/zA+wD76fkW+cn4YfgH+PP3cPeN9vP12/Vy9iD3xvbX9cH1rvZf9yX3',
  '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',
  '5AD9AAsBFQEbARwBFAH+ANoAtQCRAHAATQAiAPH/vf+H/1T/J//9/tn+uf6k/pj+jf58/mz+av56/pT+r/7C/s3+3P74/iL/',
  'Tf9v/4z/qf/I/+T/AAAgAEEAXABrAHMAdQBzAG0AaABoAGYAXABHAC0AFQD+/+b/zf+y/5L/cP9P/zf/KP8e/xH/Av/7/vj+',
  '9v7v/ur+8P7//g3/Fv8e/yz/Pv9S/2P/cP95/4D/iP+W/6j/uv/E/8j/zP/U/9v/2//V/9j/4v/r/+//7v/o/97/1f/Q/8z/',
  'wv+x/5r/hv93/2z/YP9P/z3/KP8V/wL/9P7p/uD+2f7T/sv+xf7F/s7+3P7w/gP/GP8y/0//a/+I/6n/zv/0/xcANgBTAHAA',
  'jwCrAMMA2QDpAPMA9gD7AP8A/gD1AOMAyACmAIAAWgA2AA0A5P+5/43/Y/81/wf/2v6z/pH+dv5f/kr+Of4u/i3+OP5O/mX+',
  'ff6Z/rv+6f4d/1T/i//E/wEAPgB4AKwA4AAVAUMBbAGRAbABwwHLAcoByAHGAboBoAF6AU0BGgHlAK4AdQA3APH/r/90/zf/',
  '+/7C/pD+av5P/jv+LP4f/hz+I/42/lP+cv6U/rv+7/4s/2n/ov/a/xQATACFAL4A8wAfAUABWgFyAYQBjgGMAX8BagFSATYB',
  'FAHrALwAhwBTACEA9P/E/5L/Xv8x/xD/9/7j/s3+uf6w/rP+wP7U/uv+B/8p/1L/ff+o/9L/+f8lAFUAiQC5AOIAAQEdATcB',
  'TgFhAWoBbAFnAV8BVwFLATgBHwEDAeUAxgCmAIMAXAA4ABwAAgDq/9L/uP+g/4//h/+I/5D/lf+b/6T/uP/S/+7/CQAjAEEA',
  'XgB8AJwAuQDYAPYAEgEmATIBOwFBAUcBTAFOAUsBPQErARQB9gDYALsAnQB/AFwANgAUAPb/2v+8/53/gf9s/1r/S/9D/0L/',
  'Rf9P/1//cf+F/5f/q//D/+P/BQAmAEYAaACLALEA1ADyAAYBEQEaASQBLQE1ATUBLwElARsBEgEEAe8A1AC4AKIAkgCHAHoA',
  'awBaAEoAPgAzACgAHQAUABAAFAAeACsAMQAwADAANAA8AEIARwBJAEwAUQBYAF4AXwBcAFcAVwBYAFkAWABTAFEAUgBaAGgA',
  'cQBzAHMAeACGAJoArQC9AMkA1ADjAPQABQEVASEBKwE1AT0BQQE9ATABIgEWAQoB/wDtANEAsgCXAIAAagBUADwAIAAEAOz/',
  '4P/Y/9L/zv/Q/9j/4//v//v/CwAlAEYAagCQALUA2AD9ACYBUgF7AZwBsQHBAdEB4wHzAf0B/QHzAeEByAGsAY4BbQFGARkB',
  '6gC8AI4AWQAiAO//xP+e/3z/Wv84/x3/Df8G/wX/B/8Q/x3/M/9S/3b/nP+//+j/FABEAHoAsADjABABPAFoAZMBugHcAfkB',
  'DwIfAikCLAImAhkCBQLuAdMBtAGLAVwBKAHzAMAAjwBeACsA9P+9/4z/ZP9C/yf/Ef8B//j+8v7y/vr+B/8d/z//af+W/8P/',
  '7v8XAEcAegCuAOUAGQFIAXMBmQG7AdcB7AH9AQkCDQIKAgIC9AHdAcEBogGEAV8BMwH/AMsAnABzAE8ALgANAOz/yP+o/5D/',
  'gf96/3n/f/+I/5P/o/+3/8//6/8LACkASQBqAIoApQDCAOQACgEoATwBSAFTAWEBbwF9AYIBgAF4AWwBXgFQAUEBLQEVAfsA',
  '5QDUAMIArACRAHgAZABUAEQAMwAiABUACwAEAP//+f/x/+r/6P/r//P/9v/1//P/9f///woAEgAWABcAHgAsADsASQBVAGAA',
  'awB2AIMAjACUAJcAmwCjAK4AtQC4ALgAtwC3ALcAuAC3ALAApQCdAJgAlgCUAIwAgwB6AHEAaQBeAFMASgBGAEQARgBDAD0A',
  'NwAzADQAOAA9AEMARwBKAE8AVQBdAGIAZABpAGsAbwB0AHgAfwCLAJcAoAChAJ0AmwCaAJYAkQCSAJYAlwCRAIYAfgB2AG8A',
  'ZABaAFEARwA5ACsAHgAaABYAEAAGAPz/9P/s/+v/7//3/wEACwAUABsAIwAuAD0ATwBiAHMAhACRAJoApQCwALcAvQDAAMEA',
  'wAC5ALEAqACdAI8AfgBrAFcAPgAjAAoA9v/k/8//vf+r/5r/i/+B/3v/dv9y/3X/ff+L/53/rv++/8//4//8/xgAMgBJAGAA',
  'eACMAJ8ArQC2AL0AwgDEAMMAvACwAKIAlQCFAG8AUwAzABQA9//f/8n/s/+c/4b/cv9f/1D/SP9C/z//Q/9L/1X/Y/91/4b/',
  'lv+s/8f/5P8CACIAQQBdAHUAjwCoAL4AzQDcAOkA9QD9APkA8gDpAOAA0gC+AKYAigBtAFMAPQAnAAsA6v/K/6z/j/9y/13/',
  'Tf9A/zX/Mf8t/yf/Iv8i/yn/N/9E/1D/YP91/43/p//B/9n/7P///xUAMABHAFkAaQB5AIsAnACmAKgApQCjAKYAqwCsAKgA',
  'nQCOAH4AbwBjAFcAQwAsABoACwD///H/4v/Q/8L/s/+m/5r/i/97/3L/cv91/3H/Zv9Z/1T/WP9g/2j/av9o/2j/av9x/3v/',
  'gf+E/4f/j/+c/6f/rf+y/7f/vv/H/8z/zv/S/9P/1P/b/+L/4P/Z/9L/zP/K/8j/xP+8/67/pv+k/6f/p/+h/5f/jf+G/4f/',
  'iv+L/4r/i/+R/53/p/+u/7b/wf/P/+D/8f8CAAwAFAAdADEASgBcAF8AWgBTAFMAWABYAFMATABDADgAKQAXAAQA7P/X/8H/',
  'rP+V/3r/Xf9D/zL/JP8S//v+4/7P/sT+wP7D/sT+xf7J/s/+2f7m/vb+Cf8b/zH/S/9k/37/lf+q/8D/1//t//7/DAAYACEA',
  'LQA6AEEAQwA/ADYALgAnAB8AFgAIAPr/6f/Y/8z/w/+5/6z/mv+L/4T/f/94/3L/b/9v/3D/c/95/3//hf+N/5v/qP+z/8D/',
  'zP/W/+T/8v8BAAcACAAJAAkACwAMAAsAAgDy/97/yP+0/6L/jf94/2D/RP8o/w//9P7c/sX+s/6i/pP+h/6B/oD+hP6P/p7+',
  'sv7I/t/++f4Z/z//aP+S/7f/3f8FACoAUAB4AJkAtADJANoA5gDwAPYA9gDsAN8AzgC3AJsAfQBcADMACQDg/7T/iP9d/zT/',
  'Dv/q/sz+r/6V/n/+bP5h/lz+XP5a/lv+ZP54/pH+r/7R/vX+F/83/1j/e/+f/8X/6P8FACIAPgBXAGwAewCEAIwAkwCSAIoA',
  'gQBzAGYAWABLADoAIwAIAOz/0P+4/6H/iv9x/1v/SP83/yf/GP8M/wD/+P70/vP+9v77/v/+B/8T/x//LP86/0n/W/9u/4L/',
  'l/+r/73/zP/c/+3//P8KABMAGgAiACkALQAtACwAKQAkAB0AFQAJAPz/6//Y/8j/vP+v/5//jP95/2r/X/9S/0b/PP8y/yr/',
  'J/8k/yH/H/8f/yb/Mf88/0X/Tv9X/2D/bf95/4j/lP+f/6r/tv/D/9D/3P/n//D/+/8CAAkADwAWAB4AIgAlACQAIAAcABYA',
  'EwASABAACQD///T/5v/Y/8v/vv+y/6X/l/+K/37/df9s/2b/X/9b/1b/VP9U/1X/Wv9h/2v/d/+C/4v/lv+j/7P/xf/W/+T/',
  '8P/6/wQADgAaACQAKQArACsAKgAoACIAGgAQAAYA/P/w/+P/1v/H/7r/r/+j/5n/j/+G/3//e/95/3n/ev99/4L/iP+Q/5j/',
  'o/+u/7z/yv/W/+P/7//6/wYAEQAcACQAKgAuADEAMQAxADAALQAoACEAGgASAAkA/v/y/+X/2P/K/73/sv+n/5//mP+S/4v/',
  'hf+B/3//gP+C/4T/if+P/5f/n/+o/7P/vf/H/9L/3f/o//T//v8JABMAHAAjACgAKgAtADAAMwA1ADUANAAxACwAJwAhABoA',
  'EgAJAAIA+//y/+r/4v/b/9X/zf/H/8H/vP+4/7X/tP+0/7T/tP+1/7f/uf+9/8D/xP/K/9D/1f/a/9//5f/q//D/9P/4//z/',
  '//8CAAUACAAKAAsADAAMAAwACwAKAAkACAAIAAcABQACAAAA///+//z/+v/4//b/9f/0//L/8f/w/+//7//u/+7/7f/s/+z/',
  '7f/u/+//7//v//D/8P/y//T/9f/3//j/+f/7//3//v8AAAEAAwAEAAYABwAHAAgACAAIAAgACAAHAAYABQAEAAMAAgAAAP7/',
  '/P/6//j/9v/0//L/8f/v/+7/7v/u/+3/7f/t/+3/7v/v//D/8f/y//T/9v/4//r/+//9////AQACAAQABQAGAAcABwAIAAgA',
  'CAAIAAgACAAHAAcABgAGAAUABAADAAIAAQABAAAA///+//7//f/9//z//P/8//z//P/8//z//P/8//3//f/9//7//v/+//7/',
  '////////AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
  'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
].join('');

const B64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

export function decodeVernierPopSamples(): Float32Array {
  const lut = new Int16Array(256).fill(-1);
  for (let i = 0; i < B64_ALPHABET.length; i++) {
    lut[B64_ALPHABET.charCodeAt(i)] = i;
  }
  const clean = VERNIER_POP_PCM16_B64.replace(/=+$/, '');
  const byteLen = (clean.length * 3) >> 2;
  const bytes = new Uint8Array(byteLen);
  let outIdx = 0;
  for (let i = 0; i < clean.length; i += 4) {
    const c0 = lut[clean.charCodeAt(i)];
    const c1 = lut[clean.charCodeAt(i + 1)];
    const c2 = i + 2 < clean.length ? lut[clean.charCodeAt(i + 2)] : 0;
    const c3 = i + 3 < clean.length ? lut[clean.charCodeAt(i + 3)] : 0;
    const n = (c0 << 18) | (c1 << 12) | (c2 << 6) | c3;
    if (outIdx < byteLen) bytes[outIdx++] = (n >> 16) & 0xff;
    if (outIdx < byteLen) bytes[outIdx++] = (n >> 8) & 0xff;
    if (outIdx < byteLen) bytes[outIdx++] = n & 0xff;
  }
  const count = bytes.length >> 1;
  const out = new Float32Array(count);
  const dv = new DataView(bytes.buffer);
  for (let i = 0; i < count; i++) {
    out[i] = dv.getInt16(i * 2, true) / 32768;
  }
  return out;
}
