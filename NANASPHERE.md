# nanasphere の summaly

このリポジトリは [misskey-dev/summaly](https://github.com/misskey-dev/summaly) のフォークです。
nanasphere（nanasiapps クラスターの Misskey テナント）のサマリープロキシ（URL プレビュー）として動かします。
実際に動くのは、[fruitriin/riin-summaly](https://github.com/fruitriin/riin-summaly) を `riin/` に取り込み、nanasphere の入口（`riin/nanasphere/`）を足したものです。

## 構成

| 場所 | 中身 | 由来 |
| --- | --- | --- |
| ルート（`src/`・`test/`・`Dockerfile`・`.github/workflows/test.yml` など） | misskey-dev/summaly そのまま | 上流。週 1 回、自動で PR を作って取り込む |
| `riin/` | riin-summaly そのまま＋nanasphere のパッチ | `git subtree --squash` で取り込んだ riin |
| `riin/nanasphere/` | サーバーの入口・設定・Dockerfile・テスト | nanasphere |
| `riin/tsdown.nanasphere.config.ts`・`riin/.dockerignore` | ビルドの設定 | nanasphere |
| `.github/workflows/nanasphere-*.yml` | テスト・イメージ・上流と riin の取り込み | nanasphere |

上流のファイルは変えていません。
nanasphere の変更は、新しいファイルか `riin/` の中にあります。
そのため、上流の取り込みでぶつかることはほとんどありません。

## riin から入れたもの

riin-summaly の `riin-summaly` ブランチの `b629d102a51339d2099d2a49ec0470d6dc00dd2f`（2026-12-06）を、丸ごと取り込みました。
riin の機能はすべてコードに入っていて、設定（`riin/nanasphere/config.toml`）で使うものを選びます。

| 機能 | 使うか | 補足 |
| --- | --- | --- |
| メモリ上のキャッシュ（LRU） | 使う | 成功は 1 日、失敗は 10 分。最大 2000 件 |
| in-flight dedup | 使う | 同じ URL への同時のリクエストを 1 本にまとめる |
| 経路学習キャッシュ | 使う | bootstrap は `riin/nanasphere/strategy-bootstrap.jsonl`（yodobashi → curl_cffi だけ）。学習した内容は `SUMMALY_STRATEGY_RUNTIME_PATH` に書き足す |
| hedged race | 使う | 最初の経路が 2 秒で返らないか失敗したら、残りの経路を並べて試す（riin の既定は 5 秒。Misskey が 5 秒で諦めるため短くした） |
| fallback UA（facebookexternalhit） | 使う | hedge の経路の 1 つ |
| curl_cffi（TLS の偽装） | 使う | コンテナに Python と uv と curl_cffi を入れる |
| Cloudflare Workers の proxy | 環境変数で使う | `SUMMALY_PROXY_URL` と `SUMMALY_PROXY_SECRET` があるときだけ。Worker は infra リポジトリの `cloudflare/summaly-proxy-worker/` |
| `/embed`（プレーヤーの HTML） | 使う | 公開する URL は `https://summaly.mattyaski.co` |
| PDF のタイトル | 使わない | pdfjs がメモリを使うため |
| パース失敗ログ | 使わない | |

### プラグイン

| プラグイン | 使うか | 理由 |
| --- | --- | --- |
| amazon・bluesky・wikipedia・branchio-deeplinks | 使う | 上流にもある（riin が手を入れた版） |
| youtube・spotify・twitter・npmjs・syosetu・kakuyomu | 使う | 公式の API や oEmbed で取る |
| nintendo-store・shazam・google-drive | 使う | ほかの bot の UA（facebookexternalhit など）を固定して取る |
| yodobashi・sqex・nitori | 使う | curl_cffi・proxy・家庭の回線の IP で取れる |
| dlsite・iwara・komiflo・nijie・dmm | 使わない | 性的な内容を含むサイト。riin の既定と同じく入れていない。`[plugins].allowed` に足せば使える |

## nanasphere のパッチ（`riin/` の中で riin と違うところ）

`git diff <riin を取り込んだコミット> -- riin/src riin/test` で確かめられます。

- 上流 5.4〜5.6 の変更を移した：`thumbnailStyle`（`summary.ts`・`general.ts`・`plugins/amazon.ts`・`plugins/wikipedia.ts`）、wikipedia の判定。
- `summaly()` で、プラグインが返さない `thumbnailStyle` と `sensitive` を `null` と `false` で埋める（`index.ts`）。
- 既定の UA を `SUMMALY_USER_AGENT` で変えられるようにした（`utils/got.ts`）。nanasphere の入口が `nanasphere-summaly/<version> (+https://nanasphere.7si.app)` を入れる。
- curl_cffi の経路では、既定の bot の UA を送らずに、偽装するブラウザーの UA に任せる（`utils/curl-cffi-fetch.ts`）。yodobashi.com は、TLS がブラウザーで UA が bot だと HTTP/2 の INTERNAL_ERROR で切る（2026-12-07 に確認）。プラグインが固定した UA はこれまでどおり送る。
- HTTP クライアントを got から undici の fetch に替えた（下の「HTTP クライアント」）。

## HTTP クライアント（got をやめた）

riin/ は got ではなく undici（7.25.0。cheerio も同じ版に依存している）の `fetch` で取ります。
中身は `riin/src/utils/http-client.ts` と `riin/src/utils/agent.ts` です。
ファイル名（`utils/got.ts`）と、呼び出し側の型の書き方（`Got.Response<string>`・`GotOptions`）は残しました。
riin の取り込みでぶつかる行を減らすためです。

| got の機能 | fetch での扱い |
| --- | --- |
| リダイレクトの追跡と上限（取得は 10 回、`resolveRedirect` は 5 回） | `redirect: 'manual'` で自分で追う。超えたら `Redirected N times. Aborting.` |
| タイムアウト（lookup〜response の各段・request 全体） | ヘッダーまでと本文が止まった間（`responseTimeout`）、全体（`operationTimeout`）。文言は got と同じ `Timeout awaiting '...' for Nms` |
| `downloadProgress` での受信量の上限 | 本文を読みながら数え、`contentLengthLimit` を超えたら止める（展開後のバイト数） |
| content-type・content-length の判定 | ヘッダーを受けた時点で行い、断るときは本文を読まない（got は本文をすべて受け取ってから判定していた） |
| 圧縮の展開 | fetch が展開する。Range を送ると fetch が `accept-encoding: identity` を足すので、`gzip, deflate, br` を明示する |
| `rawBody`・`body` | `rawBody` は Buffer。`body` は読むたびに UTF-8 で作る（got は常に文字列も持っていた） |
| HTTPError | 4xx・5xx は `StatusError('404 Not Found')`（got と同じ文言） |
| `res.ip` でのプライベート IP の拒否 | 接続の前に拒否する（DNS の解決結果と IP リテラル）。各ホップに効く |
| keep-alive の Agent・`SUMMALY_FAMILY` | undici の Agent（`defaultDispatcher`）。proxy の Worker には判定しない `plainDispatcher` を使う |
| `summaly({ agent: { http, https } })` | node:http の Agent は使えないので `{ dispatcher }`（undici）を渡す。`http`・`https` を渡すと例外 |

fetch が自分で足すヘッダーがあります。
`sec-fetch-mode: cors` は消せません。
`accept-language` を渡さないと `*` が付きます（nanasphere の入口は lang を渡す）。
既定の UA を決めていなかった `get()`・`head()`（favicon の確認など）は、既定の bot の UA を送るようにしました（got の時代は got の UA でした）。

riin が got の使い方を変えたとき（新しい got の呼び出し・`Got.HTTPError` など）は、取り込みでぶつかるか型検査で落ちます。
`utils/http-client.ts` の `request()` に置き換えます。

## 動かし方

```sh
cd riin
pnpm install --frozen-lockfile            # pnpm は riin/package.json の packageManager（10.x）
(cd tools/curl-cffi-fetcher && uv sync)   # curl_cffi を使うとき
pnpm exec tsdown --config tsdown.nanasphere.config.ts
SUMMALY_PORT=3000 node built-nanasphere/main.js
curl 'http://127.0.0.1:3000/?url=https%3A%2F%2Fexample.com&lang=ja-JP'
```

- `/?url=...&lang=...` と `/url?url=...` は同じ（Misskey の設定に `.../url` と書いたテナントがあったため）。
- `/healthz` は Pod の確認用、`/v` はバージョンとコミット。
- 環境変数は `riin/nanasphere/config.toml` の先頭に書いてある。

テストは `cd riin && SKIP_NETWORK_TEST=true pnpm test`（riin のテストと `riin/nanasphere/app.test.ts`）。

## イメージ

タグ `nanasphere-v<version>`（例 `nanasphere-v1.0.0`）を push すると、`.github/workflows/nanasphere-image.yml` が `ghcr.io/mattyatea/summaly:<version>` を作ります（linux/amd64 だけ）。
UA の `<version>` はこの値です。
クラスターのマニフェストではダイジェストで固定します。

## 上流（misskey-dev/summaly）の取り込み

`.github/workflows/nanasphere-upstream-sync.yml` が毎週月曜 03:00（JST）に動き、上流の master をマージしたブランチ `nanasphere/upstream-sync` と PR を作ります。

1. PR の本文で、上流と riin/ のテストの結果を見る。
2. 「riin/src へ移すか確かめるもの」に出た上流の `src/` の変更のうち、要るものを `riin/src` の同じ役割のファイルへ移す（動いているのは riin/src なので、上流の `src/` の変更は自動では効かない）。
3. マージは「Create a merge commit」で行う（上流の履歴を残す）。

上流の変更は `.github/workflows/` を含むことが多く、`GITHUB_TOKEN` ではそれを push できません。
このリポジトリだけを対象にした fine-grained PAT（Contents・Pull requests・Workflows を読み書き）を、secret `NANASPHERE_SYNC_TOKEN` に入れておきます。
ぶつかったときは PR を作らずに失敗するので、手で取り込みます。

- ワークフローから `concurrency` を外しています。
  `workflow_dispatch` で `concurrency` を付けると、ジョブが作られないまま queued のまま止まることがありました（2026-12-07）。
  同じブランチを force push するだけなので、同時に走っても壊れません。
- riin の取り込みの PR は REST（`gh api`）で作ります。
  `gh pr create` は GraphQL を使うため、期限の無い（366 日を超える）fine-grained PAT だと、親リポジトリの組織（misskey-dev）のポリシーで断られます。

```sh
git remote add upstream https://github.com/misskey-dev/summaly.git
git fetch upstream
git merge upstream/master
```

## riin（fruitriin/riin-summaly）の取り込み

`riin/` は `git subtree --squash` で入れています。
取り込んだ riin のコミットは、`git log --grep git-subtree-split` で分かります（今は `b629d102a51339d2099d2a49ec0470d6dc00dd2f`）。

GitHub Actions の「nanasphere riin sync」を手で実行すると、指定した riin のブランチかコミットを取り込む PR を作ります。
手でするときは次のとおりです。

```sh
git remote add riin https://github.com/fruitriin/riin-summaly.git
git fetch riin riin-summaly
git subtree pull --prefix=riin riin riin-summaly --squash
```

nanasphere のパッチとは 3-way でマージされます。
ぶつかったら、上の「nanasphere のパッチ」を見ながら直します。

## ライセンス

上流も riin-summaly も MIT License です（`LICENSE`・`riin/LICENSE`。著作権表示は syuilo）。
riin のコードは `riin/` にまとめて置き、出典は上の表と subtree のコミットに残しています。
