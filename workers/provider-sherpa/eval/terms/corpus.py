"""Invented dictation. Both voices speak both languages, once per sentence."""

PROJECTS = [
    "Vellquay", "Nimvane", "Brisk Thimble", "Harbor", "Quillfern", "Rillbox",
    "Moss Lantern", "Wolkenfink", "Flussfunke", "Flinkwart", "ZQ7", "Kiesel 8",
]
SKILLS = ["babysit", "ship it", "fold the draft", "prüf das", "leg es ab", "zähl nach"]
TERMS = PROJECTS + SKILLS
EXTRA = [f"{a}{b}" for a in ("Tarn", "Bram", "Drift", "Glim", "Thorn", "Mint", "Dusk", "Lark", "Pond")
         for b in ("vale", "mill", "wisp", "moss", "veil", "lyn", "beam", "shell", "wing", "briar")]
LONG = TERMS + EXTRA[:100 - len(TERMS)]

# Each row pairs a target sentence with unrelated speech. Braces mark the target for scoring.
EN = [
    ("Open {} in a new window.", 0, "Open the curtains in the morning."),
    ("The latest notes are in {}.", 1, "The weather turned cold overnight."),
    ("Could you check {} before lunch?", 2, "Could you bring a thimble and some thread?"),
    ("Send the draft to {} today.", 3, "The boats stayed in the harbour overnight."),
    ("I saved a copy in {} yesterday.", 4, "I saved the receipt for my coat."),
    ("Is {} ready to try?", 5, "Is the red box still on the table?"),
    ("We moved the files into {}.", 6, "We carried a lantern down the hill."),
    ("The tests for {} are running.", 10, "The train leaves at seven."),
    ("Please reopen {} after the break.", 0, "Please open the gate for the next group."),
    ("Do we need another build of {}?", 1, "The wind vane points east today."),
    ("There is a new issue in {}.", 2, "We took a brisk walk by the river."),
    ("The report from {} arrived early.", 3, "We had a very quiet evening."),
    ("Can you close {} for now?", 4, "A fern grew beside the stairs."),
    ("The last change broke {} again.", 5, "The last bus took a different route."),
    ("Show me the queue for {}.", 6, "Show me where the moss grows."),
    ("Please compare both runs of {}.", 10, "Please compare both lists tomorrow."),
    ("Please {} the build until it finishes.", 12, "Please watch the kettle for a minute."),
    ("When the checks finish, {}.", 13, "When the sun sets, shut the door."),
    ("Could you {} before the meeting?", 14, "Could you fold the blanket before dinner?"),
    ("If everything works, {} today.", 13, "A small ship is leaving the bay."),
]
DE = [
    ("Öffne bitte {} in einem neuen Fenster.", 7, "Öffne bitte das Fenster in der Küche."),
    ("Die Notizen stehen jetzt in {}.", 8, "Die Kinder spielen unten am Fluss."),
    ("Ist {} schon fertig?", 9, "Ist die Wäsche draußen schon trocken?"),
    ("Zeig mir die letzten Änderungen an {}.", 11, "Zeig mir den Weg zum Bahnhof."),
    ("Leg die neue Datei in {} ab.", 0, "Leg die Zeitung auf den Tisch."),
    ("Wie weit sind wir mit {}?", 1, "Wie weit ist es noch bis zum Wald?"),
    ("Ich habe {} gestern geschlossen.", 2, "Ich habe das Buch gestern gelesen."),
    ("Für {} fehlt noch ein Test.", 3, "Für den Kuchen fehlt noch etwas Mehl."),
    ("Wir testen {} am Freitag.", 4, "Wir essen heute etwas später."),
    ("Die Liste für {} ist leer.", 5, "Die kleine Kiste ist leer."),
    ("Bitte starte {} noch einmal.", 6, "Bitte starte die Uhr noch einmal."),
    ("Die Meldung kommt aus {}.", 7, "Die Wolken ziehen nach Norden."),
    ("Speichere die Kopie in {}.", 8, "Ein Funke sprang aus dem Feuer."),
    ("Kannst du {} kurz prüfen?", 9, "Kannst du den Mantel kurz halten?"),
    ("Heute arbeiten wir an {}.", 10, "Heute beginnen wir um sieben Uhr."),
    ("Such den Bericht zu {} heraus.", 11, "Im Garten liegen acht kleine Steine."),
    ("Bitte {} vor der Pause.", 15, "Bitte prüfe den Termin vor der Pause."),
    ("Wenn du fertig bist, {}.", 16, "Wenn es regnet, bleibe ich zu Hause."),
    ("Nimm die Belege und {}.", 17, "Nimm die Tasche mit zum Markt."),
    ("Ich bin mir unsicher, {} bitte.", 17, "Ich bin mir sicher, das stimmt."),
]


def cases():
    for language, rows in (("en", EN), ("de", DE)):
        for index, (template, term, control) in enumerate(rows):
            for speaker, text, target in [
                (index % 2, template.format(TERMS[term]), TERMS[term]),
                (1 - index % 2, control, None),
            ]:
                yield dict(language=language, sid=5 * speaker, text=text, target=target)
