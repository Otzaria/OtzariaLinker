// OtzariaLinker, app-code level, part 2 (docs/validation/V4_LIVE_OTZARIA.md): the "extra" files of
// scripts/live-test/make-v7-extra.mjs (ranges on both sides, two anchors in one line, an INLINE_LINKER
// record, a missing target, a line out of range, a corrupt file) through Otzaria's OWN folder scan and
// "import data" code, on BOTH a stable Otzaria and the development branch. Not part of Otzaria: kept here
// and copied into a clean checkout of the Otzaria version under test (recipe: V4_LIVE_OTZARIA.md §2).
//
//   OTZ_LINKER_EXTRA    the folder written by `node scripts/live-test/make-v7-extra.mjs <dir>`
//   OTZ_LINKER_SLICE    the official slice (make-app-slice.py: בראשית lines 0-11, רש"י על בראשית lines 0-7)
//   OTZ_APP_FLAVOR      "stable" or "dev": the version under test. INLINE_LINKER exists only in "dev"
//                       (commit 38698a8e). The test states what each flavor is expected to do with it.
//   OTZ_LINKER_OUT      optional: what the app did, as JSON
//
// Only public Otzaria API that exists in both versions is used, so the same file runs on both.
import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:otzaria/book_common/utils/link_anchor_markers.dart';
import 'package:otzaria/core/app_paths.dart';
import 'package:otzaria/data/data_providers/database_library_provider.dart';
import 'package:otzaria/data/data_providers/file_system_library_provider.dart';
import 'package:otzaria/data/data_providers/library_provider_manager.dart';
import 'package:otzaria/data/data_providers/user_books_database_holder.dart';
import 'package:otzaria/migration/database/daos/database.dart';
import 'package:otzaria/migration/database/repository/seforim_repository.dart';
import 'package:otzaria/models/book_source.dart';
import 'package:otzaria/models/links.dart';
import 'package:otzaria/settings/engine/app_settings_store.dart';
import 'package:otzaria/settings/engine/settings_repository.dart';
import 'package:otzaria/text_book/utils/link_processing.dart';
import 'package:otzaria/user_content_import/services/user_import_library.dart';
import 'package:otzaria/user_content_import/services/user_links_loader.dart';
import 'package:otzaria/user_content_import/services/user_sidecar_sync.dart';
import 'package:path/path.dart' as p;

import '../test_helpers/memory_cache_provider.dart';

const src = 'בדיקת מקשר 2 - מקור';
const tgt = 'בדיקת מקשר 2 - יעד';
const genesis = 'בראשית';
const booksDir = 'בדיקת מקשר 2';

final env = Platform.environment;
final extraPath = env['OTZ_LINKER_EXTRA'];
final slicePath = env['OTZ_LINKER_SLICE'];
final flavor = env['OTZ_APP_FLAVOR'];
final isDev = flavor == 'dev';

final observed = <String, Object?>{};
late Directory temp;
late SeforimRepository userRepo;
late MyDatabase officialDb;
final books = <String, ({BookSource source, int? categoryId, String? filePath, String? fileType})>{};

Future<void> registerBooks() async {
  for (final b in await userRepo.getAllBooksLean()) {
    books[b.title] = (source: BookSource.user, categoryId: b.categoryId, filePath: b.filePath, fileType: b.fileType);
  }
  final g = (await officialDb.database).select('SELECT id, categoryId FROM book WHERE title = ?', [genesis]).single;
  books[genesis] = (source: BookSource.official, categoryId: g['categoryId'] as int, filePath: null, fileType: null);
}

Future<List<Link>> linksOf(String title) {
  final b = books[title]!;
  return loadUserLinksForBook(bookTitle: title, bookCategoryId: b.categoryId, source: b.source, startLineIndex: 0, endLineIndex: 5000);
}

Future<List<String>> commentatorsOf(String title) {
  final b = books[title]!;
  return loadUserCommentatorTitles(bookTitle: title, bookCategoryId: b.categoryId, source: b.source);
}

String show(Link l) =>
    '${l.path2}:${l.index2}${l.index2End != null && l.index2End != l.index2 ? '-${l.index2End}' : ''} ${l.connectionType}${l.targetSource == BookSource.user ? '' : ' [${l.targetSource.wireKey}]'}';

Future<({List<String> commentaries, List<String> linksPanel, List<Link> all})> panelsAt(String title, int line1) async {
  final links = await linksOf(title);
  final commentators = await commentatorsOf(title);
  final byLine = buildLinksByLineMap(links);
  final commentaries = await getLinksforIndexs(indexes: [line1 - 1], links: links, commentatorsToShow: commentators);
  final panel = computeVisibleLinks(links: links, visibleIndices: [line1 - 1], selectedIndices: {line1 - 1}, linksByLine: byLine);
  return (commentaries: commentaries.map(show).toList(), linksPanel: panel.map(show).toList(), all: byLine[line1] ?? const <Link>[]);
}

Future<List<String>> linesOf(String title) async {
  final b = books[title]!;
  final errors = <String>[];
  final lines = await UserSidecarSync.readBookLines(filePath: b.filePath!, fileType: b.fileType, title: title, errors: errors, errorPrefix: title);
  expect(errors, isEmpty);
  return lines!;
}

Future<List<Map<String, Object?>>> userLinkRows() async {
  final db = await userRepo.database.database;
  return db
      .select(
        'SELECT sourceTitle, sourceIsUserBook, sourceLineIndex, sourceLineIndexEnd, targetTitle, targetIsUserBook, '
        'targetLineIndex, targetLineIndexEnd, connectionType, anchorStart, anchorEnd, anchorLabel FROM user_link ORDER BY id',
      )
      .map((r) => {for (final k in r.keys) k: r[k]})
      .toList();
}

String rowKey(Map<String, Object?> r) {
  String side(String t, Object? user, Object? i, Object? e) => '$t${user == 1 ? '' : ' (רשמי)'}:${(i as int) + 1}${e == null || e == i ? '' : '-${(e as int) + 1}'}';
  final anchor = r['anchorStart'] == null ? '' : ' @${r['anchorStart']}${r['anchorEnd'] == null ? '' : '-${r['anchorEnd']}'}';
  return '${side(r['sourceTitle'] as String, r['sourceIsUserBook'], r['sourceLineIndex'], r['sourceLineIndexEnd'])}'
      ' → ${side(r['targetTitle'] as String, r['targetIsUserBook'], r['targetLineIndex'], r['targetLineIndexEnd'])} ${r['connectionType']}$anchor';
}

void copyDir(Directory from, Directory to) {
  to.createSync(recursive: true);
  for (final e in from.listSync()) {
    if (e is File) e.copySync(p.join(to.path, p.basename(e.path)));
  }
}

Future<void> openFresh(String name) async {
  // a clean user_books.db (and library) for every group: the groups must not see each other's rows
  temp = await Directory.systemTemp.createTemp('linker_extra_$name');
  Directory(p.join(temp.path, 'library')).createSync(recursive: true);
  final officialPath = p.join(temp.path, 'library', 'seforim.db');
  File(slicePath!).copySync(officialPath);
  await Settings.init(cacheProvider: MemoryCacheProvider());
  await Settings.setValue(SettingsRepository.keyDbEffectivePath, officialPath);
  await Settings.setValue<String>(SettingsRepository.keyLibraryPath, p.join(temp.path, 'library'));
  await Settings.setValue<String>(SettingsRepository.keyLibraryFolderName, '');
  await UserBooksDatabaseHolder.instance.close();
  AppPaths.debugOverrideDataRootPath(p.join(temp.path, 'data'));
  userRepo = await UserBooksDatabaseHolder.instance.repository;
  officialDb = MyDatabase.withPath(officialPath, readOnly: true, official: true);
  books.clear();
  await LibraryProviderManager.instance.initialize();
}

Future<void> closeFresh() async {
  officialDb.close();
  await UserBooksDatabaseHolder.instance.close();
  LibraryProviderManager.instance.resetForTesting();
  FileSystemLibraryProvider.instance.resetForTesting();
  DatabaseLibraryProvider.instance.clearCache();
  try {
    await temp.delete(recursive: true);
  } catch (_) {}
}

Future<({int added, int failed, List<String> details})> scan(String folderPath, String category) async {
  final r = await DatabaseLibraryProvider.instance.scanAndAddExternalBooksFromFolder(folderPath, category, userRepo);
  expect(r.fatalError, isNull);
  return (added: r.addedBooks, failed: r.failedBooks, details: [for (final (t, m) in r.failedDetails) '$t: $m']);
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  final skip = extraPath == null || slicePath == null || flavor == null ? 'set OTZ_LINKER_EXTRA, OTZ_LINKER_SLICE and OTZ_APP_FLAVOR' : null;

  tearDownAll(() {
    final out = env['OTZ_LINKER_OUT'];
    if (skip == null && out != null) File(out).writeAsStringSync(const JsonEncoder.withIndent('  ').convert(observed));
  });

  group('extra files through the app ($flavor)', skip: skip, () {
    setUp(() => openFresh('g'));
    tearDown(closeFresh);

    test('ranges on both sides and two anchors in one line (folder scan)', () async {
      final folder = Directory(p.join(temp.path, 'books', booksDir));
      copyDir(Directory(p.join(extraPath!, booksDir)), folder);
      final r = await scan(folder.path, booksDir);
      observed['A.scan'] = {'added': r.added, 'failed': r.failed, 'details': r.details};
      expect(r.added, 2);
      expect(r.failed, 0);
      expect(r.details, isEmpty);
      await registerBooks();
      final rows = (await userLinkRows()).map(rowKey).toList();
      observed['A.user_link'] = rows;
      expect(rows..sort(), [
        '$src:2-3 → $tgt:5-7 REFERENCE',
        '$src:4 → $tgt:3 COMMENTARY @31-36',
        '$src:4 → $tgt:4 COMMENTARY @41-44',
      ]..sort());

      // the range on the source side shows on EVERY line of the range, the range on the target side on every target line
      final seen = <String, Object?>{};
      for (final line in [2, 3]) {
        final at = await panelsAt(src, line);
        seen['src:$line'] = at.linksPanel;
        expect(at.linksPanel, ['$tgt:5-7 REFERENCE'], reason: 'src:$line');
      }
      expect((await panelsAt(src, 4)).linksPanel, isEmpty); // line 4 holds commentary links only
      expect((await panelsAt(src, 1)).linksPanel, isEmpty);
      for (final line in [5, 6, 7]) {
        final at = await panelsAt(tgt, line);
        seen['tgt:$line'] = at.linksPanel;
        expect(at.linksPanel.where((s) => s.startsWith('$src:2')), hasLength(1), reason: 'tgt:$line (inverse of the range)');
      }
      expect((await panelsAt(tgt, 8)).linksPanel.where((s) => s.startsWith('$src:')), isEmpty, reason: 'tgt:8 is outside the range');
      expect((await panelsAt(tgt, 4)).linksPanel.where((s) => s.startsWith('$src:2')), isEmpty);
      observed['A.ranges'] = seen;

      // the anchors: raw offsets -> visible words
      final lines = await linesOf(src);
      final links = await linksOf(src);
      final byLine = buildLinksByLineMap(links);
      final anchorLinks = (byLine[4] ?? const <Link>[]).where((l) => l.anchorStart != null).toList();
      expect(anchorLinks, hasLength(2));
      final html = injectLinkAnchorMarkers(
        rawLine: lines[3],
        anchorLinks: anchorLinks,
        styleIndexByCommentator: anchorStyleIndexByCommentator(links),
        lineIndex: 3,
      );
      observed['A.anchorHtml'] = html;
      expect(RegExp('>שמעון</a>').hasMatch(html), isTrue, reason: html);
      expect(RegExp('>לוי</a>').hasMatch(html), isTrue, reason: html);
      // the offsets the tool wrote select exactly those words in the line text
      expect(lines[3].substring(31, 36), 'שמעון');
      expect(lines[3].substring(41, 44), 'לוי');
    });

    test('INLINE_LINKER through "import data": dev keeps it with its anchor; stable rejects the whole file with a message', () async {
      final folder = Directory(p.join(temp.path, 'books', booksDir));
      copyDir(Directory(p.join(extraPath!, booksDir)), folder);
      // register the books without their links file (the folder holds the two .txt files only)
      File(p.join(folder.path, '$src' '_links.json')).deleteSync();
      final r = await scan(folder.path, booksDir);
      expect(r.added, 2);
      await registerBooks();
      expect(await userLinkRows(), isEmpty);

      final path = p.join(extraPath!, 'inline', '$src' '_links.json');
      final library = UserImportLibrary(userRepo.database);
      final outcome = await library.addFiles([path]);
      final errors = outcome.allErrors;
      observed['B.import'] = {'flavor': flavor, 'links': outcome.rebuild.linksApplied, 'errors': errors};
      final rows = (await userLinkRows()).map(rowKey).toList();
      observed['B.user_link'] = rows;
      if (isDev) {
        expect(errors, isEmpty);
        expect(outcome.rebuild.linksApplied, 1);
        // stored as LINKER with the raw anchor 26-36 on source line 5, pointing at the official בראשית line 3
        expect(rows, ['$src:5 → $genesis (רשמי):3 LINKER @26-36']);
        final lines = await linesOf(src);
        expect(lines[4].substring(26, 36), 'בראשית ברא');
        final links = await linksOf(src);
        final byLine = buildLinksByLineMap(links);
        final anchorLinks = (byLine[5] ?? const <Link>[]).where((l) => l.anchorStart != null).toList();
        expect(anchorLinks, hasLength(1));
        final html = injectLinkAnchorMarkers(rawLine: lines[4], anchorLinks: anchorLinks, styleIndexByCommentator: anchorStyleIndexByCommentator(links), lineIndex: 4);
        observed['B.anchorHtml'] = html;
        expect(html, contains('>בראשית ברא</a>'));
        // what the anchor opens: the target line of the official book, line 3 (בראשית א, א)
        final target = anchorLinks.single;
        expect(target.index2, 3);
        expect(target.path2, startsWith(genesis));
        observed['B.target'] = await target.content;
      } else {
        expect(outcome.rebuild.linksApplied, 0);
        expect(errors.join('\n'), contains('סוג קישור לא מוכר: "INLINE_LINKER"'));
        expect(rows, isEmpty); // atomic: nothing of the file got in
      }
    });

    test('INLINE_LINKER inside a personal FOLDER (the way a user normally adds links): the other records of its file go with it', () async {
      final folder = Directory(p.join(temp.path, 'books', booksDir));
      copyDir(Directory(p.join(extraPath!, booksDir)), folder);
      // the tool's own main file (3 records) + the INLINE_LINKER record, in ONE links file, as the tool writes a book's records
      final linksFile = File(p.join(folder.path, '$src' '_links.json'));
      final records = (jsonDecode(linksFile.readAsStringSync()) as List).cast<Map<String, Object?>>();
      final inline = (jsonDecode(File(p.join(extraPath!, 'inline', '$src' '_links.json')).readAsStringSync()) as List).cast<Map<String, Object?>>();
      linksFile.writeAsStringSync(jsonEncode([...records, ...inline]));
      final r = await scan(folder.path, booksDir);
      observed['C.scan'] = {'flavor': flavor, 'added': r.added, 'failed': r.failed, 'details': r.details};
      await registerBooks();
      final rows = (await userLinkRows()).map(rowKey).toList();
      observed['C.user_link'] = rows;
      expect(r.added, 2);
      if (isDev) {
        expect(rows, hasLength(4));
        expect(rows, contains('$src:5 → $genesis (רשמי):3 LINKER @26-36'));
      } else {
        // the whole file is dropped, with NO message to the user (Otzaria issue #5187: failedBooks stays 0)
        expect(rows, isEmpty);
        expect(r.failed, 0, reason: 'a stable Otzaria shows no error for a rejected links file in a folder');
      }
    });

    test('missing target, line out of range, valid line, corrupt file (import data)', () async {
      final folder = Directory(p.join(temp.path, 'books', booksDir));
      copyDir(Directory(p.join(extraPath!, booksDir)), folder);
      File(p.join(folder.path, '$src' '_links.json')).deleteSync();
      await scan(folder.path, booksDir);
      await registerBooks();
      final out = <String, Object?>{};
      for (final c in ['missing', 'invalid-line', 'valid-line', 'corrupt']) {
        final library = UserImportLibrary(userRepo.database);
        final before = (await userLinkRows()).length;
        final outcome = await library.addFiles([p.join(extraPath!, c, '$src' '_links.json')]);
        out[c] = {'applied': outcome.rebuild.linksApplied, 'errors': outcome.allErrors, 'rowsAdded': (await userLinkRows()).length - before};
        for (final f in await library.list()) {
          await library.remove(f.id);
        }
        await userRepo.database.database.then((db) => db.execute('DELETE FROM user_link'));
      }
      observed['D'] = out;
      expect((out['missing'] as Map)['rowsAdded'], 0);
      expect(((out['missing'] as Map)['errors'] as List).join(), contains('לא נמצא בספרייה'));
      expect((out['corrupt'] as Map)['rowsAdded'], 0);
      expect(((out['corrupt'] as Map)['errors'] as List).join(), contains('JSON לא תקין'));
      expect((out['valid-line'] as Map)['applied'], 1);
      // known Otzaria gap (issue #5220): a line past the end of a personal book is accepted when the book declares no line count
      observed['D.invalidLineAccepted'] = (out['invalid-line'] as Map)['applied'];
    });
  });
}
