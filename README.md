# Kinopolka — personal film list

An Android app that keeps the films you want to watch and the ones you have already seen. The interface is in Russian.

- Search by title: description, KinoPoisk and IMDb ratings, year, genres, poster.
- Separate shelves for films and TV series.
- Two lists on each shelf, "want to watch" and "watched"; press and hold a poster to mark a film as watched.
- Your own 1–10 rating and a comment for each film.
- Sorting and search inside the lists; saved films are available offline.
- Loading a list of titles from a file: `{"titles": [{"name": "…", "orig": "…", "year": "1999", "series": false}]}`. Each title is found automatically by name, year and kind.
- Backup to a file and restore from it.
- In-app updates from the Releases page of this repository.

No account or key is needed. Film data comes from open sources: Wikidata (search, year, genres, length), rating.kinopoisk.ru (KinoPoisk and IMDb ratings), the film's page on kinopoisk.ru (description), Russian Wikipedia (fallback description, CC BY-SA 4.0). KinoPoisk always comes first; a film that it does not have is taken from Wikidata and Wikipedia (description, poster, director, actors), and the app checks later whether it has appeared on KinoPoisk. Optionally, a free personal key for [Kinopoisk Api Unofficial](https://kinopoiskapiunofficial.tech) can be entered in the settings to find rare films; it is stored only on the phone.

The interface is a local web page (`app/src/main/assets`) inside a thin Android shell with no third-party libraries. The APK is built by GitHub Actions on every push to `main` and published on the Releases page.
