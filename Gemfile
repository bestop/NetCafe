source "https://rubygems.org"

# Jekyll and the supported plugins at the versions GitHub Pages currently builds with
# (GitHub Pages ignores this file when it builds your site; it only matters locally).
# To upgrade: run `bundle update`, then `bundle exec jekyll serve`.
gem "github-pages", "~> 233"
gem "minima", "~> 2.5"

# Only the plugins listed here *and* under `plugins:` in _config.yml are loaded locally,
# which keeps a local build consistent with what GitHub Pages publishes.
group :jekyll_plugins do
   gem "jekyll-feed", "~> 0.18"
   gem "jekyll-seo-tag", "~> 2.8"
   gem "jekyll-sitemap", "~> 1.4"
   gem "jekyll-redirect-from", "~> 0.17"
   gem "jekyll-default-layout", "~> 0.1"
end

# Windows and JRuby do not include zoneinfo files, so bundle the tzinfo-data gem
# and associated library.
install_if -> { RUBY_PLATFORM =~ %r!(mswin|msys|mingw|java)! } do
  gem "tzinfo-data"
end
