# Kinopolka — personal film list

An Android app that keeps the films you want to watch and the ones you have already seen. The interface is in Russian.

- Search by title: description, KinoPoisk and IMDb ratings, year, genres, poster.
- Two lists, "want to watch" and "watched"; move a film between them in one tap.
- Your own 1–10 rating and a comment for each film.
- Sorting and search inside the lists; saved films are available offline.
- Backup to a file and restore from it.
- In-app updates from the Releases page of this repository.

Film data comes from [Kinopoisk Api Unofficial](https://kinopoiskapiunofficial.tech). Each user needs a free API key (500 requests per day), entered in the app settings and stored only on the phone.

The interface is a local web page (`app/src/main/assets`) inside a thin Android shell with no third-party libraries. The APK is built by GitHub Actions on every push to `main` and published on the Releases page.
