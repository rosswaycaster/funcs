#[inline(always)]
pub fn f16_to_f32(h: u16) -> f32 {
    let sign = ((h as u32) & 0x8000) << 16;
    let exp = (h >> 10) & 0x1F;
    let frac = (h & 0x03FF) as u32;

    let bits = if exp == 0 {
        if frac == 0 {
            sign
        } else {
            // Subnormal f16 -> normal f32
            let mut f = frac;
            let mut e: u32 = 127 - 14;
            while (f & 0x0400) == 0 {
                f <<= 1;
                e -= 1;
            }
            f &= 0x03FF;
            sign | (e << 23) | (f << 13)
        }
    } else if exp == 0x1F {
        // Inf / NaN -> clamp to finite large or NaN-safe 0
        if frac == 0 {
            sign | 0x7F80_0000
        } else {
            0
        }
    } else {
        let e = (exp as u32) + (127 - 15);
        sign | (e << 23) | (frac << 13)
    };
    f32::from_bits(bits)
}

#[inline(always)]
pub fn sqrtf(x: f32) -> f32 {
    if x <= 0.0 {
        return 0.0;
    }
    #[cfg(target_arch = "wasm32")]
    {
        use core::arch::wasm32::*;
        let v = f32x4_splat(x);
        f32x4_extract_lane::<0>(f32x4_sqrt(v))
    }
    #[cfg(not(target_arch = "wasm32"))]
    {
        let mut y = f32::from_bits(0x5f37_59df - (x.to_bits() >> 1));
        for _ in 0..4 {
            y = y * (1.5 - 0.5 * x * y * y);
        }
        x * y
    }
}

#[inline(always)]
pub fn roundf_ties_away(x: f32) -> f32 {
    if x >= 0.0 {
        (x + 0.5) as i32 as f32
    } else {
        (x - 0.5) as i32 as f32
    }
}

#[inline(always)]
pub fn expf(x: f32) -> f32 {
    if x <= -87.3365 {
        return 0.0;
    }
    if x >= 88.0 {
        return 1.6516363e38;
    }
    const INV_LN2: f32 = 1.4426950408889634;
    const LN2_HI: f32 = 0.693145751953125;
    const LN2_LO: f32 = 1.428606765330187e-6;

    let kf = roundf_ties_away(x * INV_LN2);
    let k = kf as i32;
    let r = (x - kf * LN2_HI) - kf * LN2_LO;

    let p = 1.0
        + r * (1.0
            + r * (0.5
                + r * (0.16666667
                    + r * (0.041666668 + r * (0.008333334 + r * 0.0013888889)))));

    let pow2k = f32::from_bits(((k + 127) as u32) << 23);
    p * pow2k
}

#[inline(always)]
pub fn lnf(x: f32) -> f32 {
    if x <= 0.0 {
        return -1.0e30;
    }
    let bits = x.to_bits();
    let mut e = ((bits >> 23) & 0xFF) as i32 - 127;
    let mut m = f32::from_bits((bits & 0x007F_FFFF) | 0x3F80_0000);
    if m > 1.41421356 {
        m *= 0.5;
        e += 1;
    }
    let u = (m - 1.0) / (m + 1.0);
    let u2 = u * u;
    let poly = u * (2.0 + u2 * (0.6666667 + u2 * (0.4 + u2 * (0.2857143 + u2 * 0.22222222))));
    poly + (e as f32) * 0.6931471805599453
}

#[allow(dead_code)]
#[inline(always)]
pub fn powf(base: f32, exp: f32) -> f32 {
    if base <= 0.0 {
        return 0.0;
    }
    expf(exp * lnf(base))
}

#[inline]
pub fn sincosf(x: f32) -> (f32, f32) {
    const TWO_OVER_PI: f32 = 0.6366197723675814;
    const PI_2_HI: f32 = 1.570796251296997;
    const PI_2_MID: f32 = 7.549789415861597e-8;
    const PI_2_LO: f32 = 5.390302529957765e-15;

    let nf = roundf_ties_away(x * TWO_OVER_PI);
    let n = nf as i32;
    let r = ((x - nf * PI_2_HI) - nf * PI_2_MID) - nf * PI_2_LO;
    let r2 = r * r;

    let s = r * (1.0 + r2 * (-0.16666667 + r2 * (0.008333334 + r2 * (-0.0001984127 + r2 * 2.755732e-6))));
    let c = 1.0 + r2 * (-0.5 + r2 * (0.041666668 + r2 * (-0.0013888889 + r2 * 2.4801587e-5)));

    match n.rem_euclid(4) {
        0 => (s, c),
        1 => (c, -s),
        2 => (-s, -c),
        _ => (-c, s),
    }
}

#[inline(always)]
pub fn erff(x: f32) -> f32 {
    let sign = if x < 0.0 { -1.0 } else { 1.0 };
    let ax = if x < 0.0 { -x } else { x };
    if ax > 5.5 {
        return sign;
    }
    const P: f32 = 0.3275911;
    const A1: f32 = 0.254829592;
    const A2: f32 = -0.284496736;
    const A3: f32 = 1.421413741;
    const A4: f32 = -1.453152027;
    const A5: f32 = 1.061405429;

    let t = 1.0 / (1.0 + P * ax);
    let poly = t * (A1 + t * (A2 + t * (A3 + t * (A4 + t * A5))));
    let y = 1.0 - poly * expf(-ax * ax);
    sign * y
}

#[inline(always)]
pub fn gelu(x: f32) -> f32 {
    0.5 * x * (1.0 + erff(x * 0.7071067811865475))
}

#[allow(dead_code)]
#[inline(always)]
pub fn sigmoid(x: f32) -> f32 {
    if x >= 0.0 {
        1.0 / (1.0 + expf(-x))
    } else {
        let e = expf(x);
        e / (1.0 + e)
    }
}

const fn make_crc32_table() -> [u32; 256] {
    let mut table = [0u32; 256];
    let mut i = 0usize;
    while i < 256 {
        let mut crc = i as u32;
        let mut j = 0;
        while j < 8 {
            if (crc & 1) != 0 {
                crc = (crc >> 1) ^ 0xEDB8_8320;
            } else {
                crc >>= 1;
            }
            j += 1;
        }
        table[i] = crc;
        i += 1;
    }
    table
}

static CRC32_TABLE: [u32; 256] = make_crc32_table();

pub fn crc32_ieee(data: &[u8]) -> u32 {
    let mut crc = 0xFFFF_FFFFu32;
    let mut i = 0usize;
    while i < data.len() {
        let idx = ((crc ^ (data[i] as u32)) & 0xFF) as usize;
        crc = (crc >> 8) ^ CRC32_TABLE[idx];
        i += 1;
    }
    !crc
}
