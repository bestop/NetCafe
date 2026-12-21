# Vendored third-party scripts (README.txt so that Jekyll never treats it as a page)

Served from this site instead of a public CDN so pages do not depend on unpkg / jsDelivr
being reachable, and so the versions are pinned. Files are the unmodified upstream builds.

| File | Library | Version | Licence | Source |
| --- | --- | --- | --- | --- |
| `valine.min.js` | [Valine](https://valine.js.org) (LeanCloud comments) | 1.5.3 | GPL-2.0 | https://unpkg.com/valine@1.5.3/dist/Valine.min.js |
| `vue.min.js` | [Vue.js](https://v2.vuejs.org) (production build, used by `sal.html`) | 2.7.14 | MIT | https://cdn.jsdelivr.net/npm/vue@2.7.14/dist/vue.min.js |

SHA-256:

```
2dbfd2ab5cc5d1e70de1bab2fdbb9eeb82beb252a3545b4e8793e57014b95716  valine.min.js
d601f229247b261d18181988f7337b3f652165187f3c22a109821a50ea96a0f9  vue.min.js
```

To upgrade, download the new `dist/*.min.js` from the project's release, keep its licence
banner, overwrite the file here and update the table above.
