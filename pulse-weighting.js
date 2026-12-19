// Adaptation of attenuated main excitation (Alku et al.,
// Interspeech 2012). The strongest local prediction error is a timing
// proxy for a pulse. We do not measure glottal closure. Fit the quieter
// part of each cycle more strongly so a harmonic is less likely to take
// the place of a resonance. See docs/RECORDING_REVIEW.md.
const DEPTH = 0.01;
const DURATION = 0.4;  // fraction of one period
const BEFORE = 0.8;    // fraction of the attenuated interval before the pulse
const RAMP = 2;        // samples at the LPC rate

function peak(energy, lo, hi) {
  let best = lo, value = -1;
  for (let i = lo; i <= hi; i++) {
    const v = energy[i] + 0.5 * (energy[i - 1] + energy[i + 1]);
    if (v > value) { best = i; value = v; }
  }
  return best;
}

// Trace in both directions from the middle of the window, where the
// taper is smallest. Search within one fifth of a period at each step.
function attenuate(energy, weights, n, order, period) {
  const first = Math.max(order, Math.floor((n - period) / 2));
  const last = Math.min(n - 2, Math.ceil((n + period) / 2));
  const anchor = peak(energy, first, last);
  const duration = DURATION * period;
  weights.fill(1, 0, n);
  for (let direction = -1; direction <= 1; direction += 2) {
    let at = anchor;
    while (at > order && at < n - 2) {
      const start = at - BEFORE * duration, end = start + duration;
      for (let i = Math.max(order, Math.floor(start - RAMP)); i < Math.min(n, end + RAMP); i++) {
        const distance = Math.max(0, start - i, i - end);
        weights[i] = Math.min(weights[i], DEPTH + (1 - DEPTH) * distance / RAMP);
      }
      const next = at + direction * period;
      if (next < order || next >= n - 1) break;
      at = peak(energy, Math.max(order, Math.round(next - 0.2 * period)),
        Math.min(n - 2, Math.round(next + 0.2 * period)));
    }
  }
}

// In-place Cholesky solve. Rows and columns 1..order hold the Gram
// matrix's lower triangle. Column zero holds the right-hand side.
function solve(matrix, order, coefficients, floor) {
  const stride = order + 1;
  for (let j = 1; j <= order; j++) {
    const row = j * stride;
    for (let k = 1; k <= j; k++) {
      let v = matrix[row + k];
      for (let h = 1; h < k; h++) v -= matrix[row + h] * matrix[k * stride + h];
      if (j === k) {
        if (!(v > floor)) return false;
        matrix[row + k] = Math.sqrt(v);
      } else {
        matrix[row + k] = v / matrix[k * stride + k];
      }
    }
    let v = matrix[row];
    for (let k = 1; k < j; k++) v -= matrix[row + k] * coefficients[k];
    coefficients[j] = v / matrix[row + j];
  }
  for (let j = order; j > 0; j--) {
    let v = coefficients[j];
    for (let k = j + 1; k <= order; k++) v -= matrix[k * stride + j] * coefficients[k];
    coefficients[j] = v / matrix[j * stride + j];
  }
  return true;
}

export class PulseWeighting {
  // Refit a[1..order] in place. x and R are reusable workspaces, so
  // only x[0..n-1] and R[0..order] belong to this frame and ceiling.
  refit(x, n, order, period, R, a, strength = 1, raw = R, lagFactor = 0) {
    if (!(period >= 8 && period <= n / 2 && n >= 4 * order && R[0] > 0
        && strength > 0 && strength <= 1)) return null;
    const stride = order + 1;
    if (!this.energy || this.energy.length < n) {
      this.energy = new Float64Array(n);
      this.weights = new Float64Array(n);
    }
    if (!this.matrix || this.matrix.length < stride * stride) {
      this.matrix = new Float64Array(stride * stride);
    }
    const { energy, weights, matrix } = this;
    energy[order - 1] = 0;
    for (let i = order; i < n; i++) {
      let v = x[i];
      for (let j = 1; j <= order; j++) v -= a[j] * x[i - j];
      energy[i] = v * v;
    }
    attenuate(energy, weights, n, order, period);

    // Start from the zero-extended ordinary normal equations and
    // subtract just the attenuated part of each affected outer product.
    for (let j = 1; j <= order; j++) {
      for (let k = 0; k <= j; k++) matrix[j * stride + k] = raw[j - k];
    }
    for (let i = order; i < n; i++) {
      if (weights[i] === 1) continue;
      for (let j = 1; j <= order; j++) {
        const offset = j * stride, factor = strength * (1 - weights[i]) * x[i - j];
        for (let k = 0; k <= j; k++) matrix[offset + k] -= factor * x[i - k];
      }
    }
    // Window the whole weighted covariance, including the subtraction.
    if (lagFactor) {
      for (let j = 1; j <= order; j++) for (let k = 0; k < j; k++)
        matrix[j * stride + k] *= Math.exp(-lagFactor * (j - k) ** 2);
    }
    if (!solve(matrix, order, a, R[0] * 1e-11)) return null;

    // Score prediction error using all samples at full weight, retaining
    // the original lag window if the live solver used one.
    // Expand sum((x[i] - sum(a[j] * x[i-j]))^2) using the original R.
    let error = R[0];
    for (let j = 1; j <= order; j++) {
      let v = a[j] * R[0] - 2 * R[j];
      for (let k = 1; k < j; k++) v += 2 * a[k] * R[j - k];
      error += a[j] * v;
    }
    return Number.isFinite(error) && error > 0 ? error : null;
  }
}
