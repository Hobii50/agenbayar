# AgenBayar — dompet berbatas untuk agen AI (Aevum Builder Challenge #1)

> **Bayar per tugas, tanpa memberi agen kunci dompet penuh.**
> AgenBayar adalah dompet tUSD8 berbatas untuk agen AI di **QDay Aevum testnet
> (chain 44005)**: pemilik mendeposit tUSD8 sekali, lalu memberi SATU kunci agen
> izin berbatas — satu layanan yang boleh dibayar, batas per tugas, batas harian,
> tanggal kedaluwarsa — yang bisa dicabut dalam satu klik. Agen membayar per
> tugas, gasless lewat tanda tangan EIP-712, dan setiap pembayaran tercatat di
> UsageRegistry. Semua nilai di sini adalah **tUSD8 TEST (nilai Rp0)**.

Dibangun di atas [QDay Aevum starter kit](docs/starter-kit-README.md) (Checkout,
relayer EIP-3009, dan web app-nya dipakai ulang). Satu-satunya biaya adalah gas
testnet (tQDAY, ±1 gwei) — tanpa fee platform, 100% dana masuk ke penerima.

## Kenapa ini ada

Agen AI (bot riset, bot dagang, asisten) butuh membayar sendiri per tugas —
mis. 0,01 tUSD8 per ringkasan — tapi memberi agen akses dompet penuh itu
berbahaya: kunci bocor = dana habis; agen ngeloop = saldo cepat habis. AgenBayar
menerapkan *least privilege* on-chain, sesuai kriteria judging #4 (*creative
agentic mechanics*), #5 (*scoped session keys, spending limits*), dan #7
(*safety / trust / control*):

| Batas | Di mana |
|---|---|
| Hanya kunci agen di grant yang boleh belanja | `AgentWallet.spend` / `spendWithAuthorization` |
| Hanya SATU payee (layanan) per grant | `Grant.payee`, dicek di kontrak + relayer |
| Batas per tugas (`maxPerTask`) | kontrak, per `spend` |
| Batas harian (`dailyLimit`, reset tiap hari UTC) | kontrak, per periode `block.timestamp / 1 days` |
| Kedaluwarsa (`expiry`) | kontrak |
| Cabut 1 klik (`revokeGrant`) | kontrak, langsung berlaku |
| Satu pembayaran per `taskId` (anti-replay) | `taskUsed` + nonce tanda tangan `keccak256(grantId, taskId)` |
| Dana hanya dari deposit pemilik grant itu | `creditOf` per penyetor; pemilik lain tidak bisa menariknya |

Kelemahan template yang diperbaiki: di `Checkout` siapa pun bisa `pay(orderId, 1)`
= 0,000001 tUSD8 lalu mengklaim order "lunas". Di AgenBayar, payee, jumlah, batas,
dan ikatan tugas semuanya ditegakkan on-chain — jangan pernah jadikan event saja
sebagai bukti, selalu cek jumlahnya.

## Arsitektur

```
Pemilik (browser) ──deposit tUSD8──> AgentWallet ──spend──> Payee (layanan)
                          │  createGrant(spender, payee, caps, expiry)
                          │  revokeGrant (1 klik) / withdraw (sisa kredit)
                          │
Agen (session key) ──sign EIP-712 SpendAuthorization──> Relayer (/api/relay-spend)
                          │  spendWithAuthorization (relayer bayar gas)
                          └─> UsageRegistry.recordUsage ──> Dashboard (/agents)
```

### Kontrak (`contracts/src/`)

- **`AgentWallet.sol`** — dompet + grant. EIP-712 domain `AgenBayar v1`.
  `createGrant`, `revokeGrant`, `deposit`, `withdraw`, `spend` (agen bayar gas
  sendiri), `spendWithAuthorization` (gasless, relayer yang kirim), view
  `grant`, `spentToday`, `creditOf`, `isTaskUsed`, `spendAuthorizationNonce`.
- **`UsageRegistry.sol`** — ledger append-only pemakaian per tugas. Hanya
  AgentWallet yang bisa mencatat (`recordUsage`); view `usageCount`, `usageAt`,
  `totalSpent`, `spentInPeriod`; event `UsageRecorded`.
- **`Checkout.sol`** (template, tidak diubah) — checkout standar + gasless
  EIP-3009, tetap tersedia di `/checkout` sebagai contoh.

### Web app (`web/src/app/`)

- **`/agents`** — dashboard AgenBayar: deposit, buat grant, daftar grant
  (status, terpakai hari ini, total, revoke 1 klik), bayar per tugas (gasless
  atau langsung), dan feed pemakaian realtime dari event `UsageRecorded`
  (refresh 15 detik).
- **`/checkout`** — checkout template (standar + gasless EIP-3009).
- **`/activity`** — feed event `Paid` dari Checkout.
- **`/api/relay-spend`** — relayer gasless untuk agen: hanya
  `AgentWallet.spendWithAuthorization`, hanya grant yang masih berlaku, hanya
  payee grant itu, hanya dalam batas per tugas/harian, hanya task yang belum
  dibayar; simulasi dulu sebelum kirim; rate limit per IP & per spender +
  batas harian (di memori proses — cukup untuk demo; pindah ke store bersama
  sebelum diandalkan di serverless, seperti `/api/relay`).
- **`/api/relay`** — relayer gasless template untuk Checkout.

## Alamat kontrak

### Fork lokal (chain 440050, `make fork`, 3 Des 2026)

| Kontrak | Alamat |
|---|---|
| AgentWallet | `0xB06901eFdF54DCd503a36B806b509e95Bb5EeF1d` |
| UsageRegistry | `0xda726F50535529aAe3ae614A4FAe776179d1e9aA` |
| Checkout (template) | `0x6365626b5283695Afb6d4acdFA6F4556d629e762` |
| tUSD8 (asli, fork) | `0x456569838f1d43009A91ebA4263147Afd7233483` |

Deploy tx AgentWallet: `0x7ca78fd5d3583599602b837f5c9bec052884ad8d15a01f1307d1b7d1766d1b25`
(blok 4764714). Deploy tx Checkout: `0x827dfe98d56436a8a1fbf9a5b25fae5d5bf6b69dfb1b75fb2c2deef917a585c1`.

### Aevum testnet (chain 44005) — DEPLOY 8 Des 2026 ✅

| Kontrak | Alamat |
|---|---|
| AgentWallet | `0x9BB8d12D5bb959c4a3EF8537BeA9CA66f87feB42` |
| UsageRegistry | `0xbD15283915e91a400255cB45B70C9f2e8bE2770F` |
| tUSD8 (asli) | `0x456569838f1d43009A91ebA4263147Afd7233483` |

Deploy tx AgentWallet: `0x33885a9998f7352a0053001a609dcbdb8c82d664bf1356201cf68d12ab89d64c`
(blok 5204580). Faucet QDay masuk 8 Des 21:42 WIB (1 tQDAY + 5 tUSD8 ke
wallet test `0x93281669EC849A7cd92204bCe40D798087B084C2`). Lihat `BUILD_LOG.md` §9.

### Bukti on-chain (Aevum testnet, 8 Des 2026)

Alur lengkap dijalankan terhadap kontrak testnet di atas (owner = spender =
relayer = wallet test; payee `0xED804bD05FFABd816484dfa1871BEC1d26F202CD`):

| Langkah | Tx | Blok |
|---|---|---|
| Approve 2 tUSD8 ke wallet | `0x5318ae0bc8c219bb546469b3a060a438c5f01ee8727d05bbea6777dfbc42dcf0` | 5204749 |
| Deposit 2 tUSD8 | `0x9ef9d8aed283c0ff83b2ec2628ce700359d90f824f93f5e9629c42c44386aafa` | 5204770 |
| Buat grant 1 (cap 1 / hari 2 tUSD8) | `0xeb5cb7f48780975b3780dd1eb341abf011265a2277997e2fb08d629c774d8230` | 5204811 |
| Spend langsung 1 tUSD8 (task 1) | `0x14153e88314c5d46a4ebbd52531c0c23916ae3ffe7db6e7e883ce565933bb2ce` | 5204843 |
| Spend gasless 1 tUSD8 (task 2, EIP-712) | `0x86a2a409ffcf670ccb5e4a661c10406dff1c2ef27eb55cc58b4de6e301b68e04` | 5204923 |
| Revoke grant 1 | `0x8189e25731ba8988273ba9459123417bd1abce04bf6b96ddd720cd78c6fbc31f` | 5204955 |

Sesudah dua spend: payee = 2 tUSD8, `totalSpent(grant)` = 2,0 tUSD8,
`usageCount` = 2, `creditOf` = 0. Spend sesudah revoke revert
`GrantIsRevoked` — sesuai desain. Grant id:
`0x639c004da9355208ea0280cd86312767125eed9fbe386d92af37b7450c721293`.

## Bukti on-chain (fork lokal)

Alur lengkap dijalankan terhadap kontrak fork di atas (akun anvil publik, lokal saja):

| Langkah | Tx |
|---|---|
| Deposit 10 tUSD8 (owner anvil-0) | `0xb7b25bd7c99abf6e83a74f44bffaf8af8abaf4ae8dad9c7befe6b295454f0a3f` |
| Buat grant (agen anvil-1 → payee anvil-2, cap 1 / hari 2 tUSD8) | `0x9a7ae1b5eb297bd153815de331c60d8b009af9ee629734588cdf3a6e257a503b` |
| Spend gasless 1 tUSD8 (agen tanda tangan, relayer anvil-3 kirim) | `0x7db1eb9ecb6ed3b790e7122a65ca4f6a6ae6f91ccce914830f1d72fbb9590ecf` |
| Spend gasless 1 tUSD8 via relayer web `/api/relay-spend` | `0xd3452b3240f00dcb53e224cbdd48587dd3205b00062adfcb9da3721dc41f6cf6` |
| Checkout standar 1 tUSD8 (template) | `0x0595a174e3d3b2dd8063ea0b304609c5e7411acf32591af982da8fb2a1cf4639` |
| Checkout gasless 1 tUSD8 (template, EIP-3009) | `0xa8d8cd1b673ec2c8b8848002e0699269d1f6d8f03b240eda9266bd9cb266956a` |

Setelah dua spend gasless: payee `0x3C44…3BC` = 2,7 tUSD8 (0,7 bawaan fork +
2× 1,0 dari grant), `totalSpent(grant)` = 2,0 tUSD8, `usageCount` = 2.

## Cara reproduksi (dari nol)

Prasyarat: Node 22+, git. Semua gratis/testnet; tidak ada mainnet, tidak ada
wallet asli.

```sh
# 1. Toolchain
npm install -g pnpm
curl -L https://foundry.paradigm.xyz | bash && foundryup   # tambah ~/.foundry/bin ke PATH

# 2. Dependensi + cek penuh (build + Shanghai check + 26 unit test + 5 fork test + typecheck)
make install
make check

# 3. Fork lokal Aevum (terminal 1) — chain 440050 di 127.0.0.1:8555, tUSD8 asli
make fork

# 4. Deploy + dana test lokal (terminal 2)
make deploy-fork                  # Checkout template
make deploy-agenbayar-fork        # AgentWallet + UsageRegistry
make deal TO=0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266 AMOUNT=100

# 5. Web app (terminal 3). Salin web/.env.example ke web/.env.local dan isi
#    alamat fork dari langkah 4 (NEXT_PUBLIC_*_FORK) + RELAYER_PRIVATE_KEY
#    (kunci anvil publik, HANYA untuk fork lokal).
pnpm dev                          # http://localhost:3000 (mode webpack, lihat Batasan)
```

Lalu di browser: buka `/agents`, hubungkan wallet (akun anvil 0 untuk pemilik),
deposit, buat grant untuk kunci agen, lalu ganti ke wallet agen dan bayar per
tugas (gasless bila relayer jalan, atau langsung). Feed pemakaian muncul di
bawah halaman yang sama.

### Deploy ke Aevum testnet — SUDAH DEPLOY 8 Des 2026 ✅

```sh
# Wallet test khusus lomba (keystore aevum-lomba2):
#   ~/.foundry/keystores/aevum-lomba2  ->  0x93281669EC849A7cd92204bCe40D798087B084C2
# Faucet sudah diklaim (Discord QDay /faucet, 1 tQDAY + 5 tUSD8, 8 Des 21:42 WIB).
# JANGAN pakai keystore lama aevum-lomba (0x8fEc…6952) — password-nya hilang.
make deploy-agenbayar-aevum ACCOUNT=aevum-lomba2
# Alamat hasil deploy sudah diisi ke web/.env.local (NEXT_PUBLIC_*_AEVUM);
# isi yang sama ke env Vercel, lalu deploy web (root `web`, NEXT_PUBLIC_NETWORKS=aevum).
```

## Test

```sh
cd contracts
forge test --no-match-path 'test/fork/*'            # 26 unit test
forge test --match-path 'test/fork/*' --fork-url https://rpc-test.qday.info   # 5 fork test vs tUSD8 asli
```

Hasil 3 Des 2026: **26/26 unit + 5/5 fork hijau** (11 Checkout + 15 AgentWallet;
3 Checkout fork + 2 AgenBayar fork). `make check` juga menjalankan Shanghai
check (bytecode bebas opcode Cancun) dan `pnpm -r typecheck`.

## Batasan & hal yang belum dilakukan

- **Sudah deploy ke testnet 44005** (8 Des 2026, lihat § alamat kontrak di atas).
- **Belum push GitHub / deploy Vercel / submit DoraHacks** — butuh login Juragan.
- Relayer limits di memori proses (tiap instance Vercel punya salinan sendiri).
  Untuk produksi, pindah ke store bersama (Redis/dll).
- Grant tidak bisa di-list dari chain (mapping saja); web app menyimpan id
  grant di `localStorage` browser. Grant yang dibuat di browser lain tidak
  muncul otomatis — tempel id-nya manual (belum ada input tempel id; daftar
  hanya dari browser yang sama).
- `next dev` default (Turbopack) gagal memuat `next/font/google` di lingkungan
  ini (`Can't resolve '@vercel/turbopack-next/internal/font/google/font'`);
  script dev memakai `next dev --webpack` sebagai workaround. `next build`
  (webpack) berjalan normal.
- tUSD8 `DOMAIN_SEPARATOR` dihitung dinamis dari `block.chainid`: tanda tangan
  EIP-3009/EIP-712 untuk fork (440050) TIDAK berlaku di testnet (44005) dan
  sebaliknya — selalu tanda tangan dengan chain id jaringan yang dipakai.
- Verifier explorer belum jalan (`forge verify-contract` gagal); cantumkan
  alamat kontrak + link commit persis yang di-deploy di submission (catatan
  template).
- Daily limit memakai hari UTC (`block.timestamp / 1 days`).

## Roadmap

1. Deploy testnet + transaksi bukti end-to-end di 44005 (butuh faucet).
2. Repo GitHub publik + deploy Vercel + video demo 2–3 menit + submit
   DoraHacks sebelum **11 Des 2026 15:00 WIB** (target internal 10 Des malam).
3. Input tempel grant id + halaman struk per tugas (`/agents/receipt/...`).
4. Relayer limits di store bersama; dukungan multi-payee per grant (allowlist).
5. Demo agen contoh (agen ringkas berita) yang membayar per tugas secara live.

## Lisensi

MIT — lihat `LICENSE`. Template starter kit © QDay (lihat `NOTICE.md`).
