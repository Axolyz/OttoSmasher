#!/bin/sh
# 把构建好的文件传到这个标签的 Release 草稿；没有就新建，已经发布的不动（.github/workflows 的 release 任务）。
# 用法：tools/release_upload.sh <标签> <目录>；仅创建时写入正文，后续只传附件。
set -eu
tag="$1"
dir="$2"
if ! gh release view "$tag" >/dev/null 2>&1; then
  gh release create "$tag" --draft --verify-tag --title "OttoSmasher ${tag#v}" --notes-file "$(dirname "$0")/release_notes.md"
fi
if [ "$(gh release view "$tag" --json isDraft --jq .isDraft)" != "true" ]; then
  echo "::error::Release $tag 已经发布，不覆盖"
  exit 1
fi
gh release upload "$tag" "$dir"/*.zip "$dir"/*.sha256 --clobber
