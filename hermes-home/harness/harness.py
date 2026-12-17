#!/usr/bin/env python3
"""Template test harness: verifikasi logika APK/kode tanpa emulator.
Pola: isolasi fungsi murni, mock dependensi Android/framework, assertion eksplisit,
cetak PASS/FAIL per kasus + ringkasan, exit 0 bila semua PASS, 1 bila ada FAIL.
Ganti contoh di bawah dengan logika yang mau diuji (impor/salin fungsi aslinya)."""
import sys

# --- contoh logika yang diuji (mis. dari APK: hitung diskon + format harga) ---
def harga_akhir(harga, persen_diskon):
    if harga < 0: raise ValueError("harga negatif")
    diskon = max(0, min(100, persen_diskon))
    return round(harga * (100 - diskon) / 100)

def format_rupiah(n):
    return "Rp" + f"{n:,}".replace(",", ".")

# --- mock dependensi Android/framework bila logika butuh ---
class MockSharedPreferences:
    def __init__(self): self.data = {}
    def put(self, k, v): self.data[k] = v
    def get(self, k, default=None): return self.data.get(k, default)

CASES = [
    ("tanpa diskon", lambda: harga_akhir(100000, 0), 100000),
    ("diskon 10%", lambda: harga_akhir(100000, 10), 90000),
    ("diskon dibatasi 100%", lambda: harga_akhir(50000, 150), 0),
    ("format rupiah", lambda: format_rupiah(1234567), "Rp1.234.567"),
    ("mock prefs simpan-ambil", lambda: (lambda p: (p.put("k", 7), p.get("k"))[1])(MockSharedPreferences()), 7),
]

def main():
    gagal = 0
    for nama, fn, expected in CASES:
        try:
            got = fn()
            ok = got == expected
            print(f"{'PASS' if ok else 'FAIL'}: {nama} -> {got!r} (expected {expected!r})")
            gagal += 0 if ok else 1
        except Exception as e:
            gagal += 1
            print(f"FAIL: {nama} -> exception {e!r} (expected {expected!r})")
    print(f"RINGKASAN: {len(CASES)-gagal}/{len(CASES)} PASS, {gagal} FAIL")
    print("PASS" if gagal == 0 else "FAIL")
    return 0 if gagal == 0 else 1

if __name__ == "__main__":
    sys.exit(main())
