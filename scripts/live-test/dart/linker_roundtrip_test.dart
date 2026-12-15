// OtzariaLinker, app-code level, part 3 (docs/validation/V4_LIVE_OTZARIA.md): an ORACLE for any folder the tool wrote.
// Every record of every `*_links.json` in the folder is read here independently of Otzaria; the folder is then scanned by
// Otzaria's own personal-books code (DatabaseLibraryProvider.scanAndAddExternalBooksFromFolder), and each record must have
// become exactly the `user_link` row the file says: same two lines (0-based), same range ends, same raw anchor offsets, same type
// (the stored spelling), and the commentary panel of the base book must show the link on its line. Nothing about the file is
// assumed beyond the format contract (docs/contracts/LINK_FORMATS.md), so it checks the tool's output, not its own idea of it.
//
//   OTZ_LINKER_RT      a folder holding the books (.txt) and the tool's *_links.json, flat (the personal folder)
//   OTZ_LINKER_SLICE   the official slice
//   OTZ_APP_FLAVOR     "stable" or "dev"
//   OTZ_RT_EXPECT      "all" (default): every record must land; "reject-inline": a record of type INLINE_LINKER must make a
//                      STABLE Otzaria drop its whole file (and DEV keep all of it)
//   OTZ_LINKER_OUT     optional JSON of what the app did
import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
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
import 'package:otzaria/user_content_import/services/user_links_loader.dart';
import 'package:path/path.dart' as p;

import '../test_helpers/memory_cache_provider.dart';

final env = Platform.environment;
final isStable = env['OTZ_APP_FLAVOR'] == 'stable';

String stripExt(String name) => name.contains('.') ? name.substring(0, name.lastIndexOf('.')) : name;

/// What the FILE says, per record, in the spelling Otzaria stores (user_link): 0-based lines, raw anchor, upper-case type.
Map<String, Object?> expected(String sourceTitle, Map<String, Object?> r) {
  final type = (r['Conection Type'] as String? ?? 'reference').trim().toUpperCase().replaceAll(RegExp(r'[\s-]+'), '_');
  final start = (r['start'] as num?)?.toInt();
  var end = (r['end'] as num?)?.toInt();
  if (start == null || (end != null && end <= start)) end = null; // a point anchor (UIP: end <= start is lowered, not rejected)
  final inline = type == 'INLINE_LINKER';
  return {
    'sourceTitle': sourceTitle,
    'sourceLineIndex': (r['line_index_1'] as num).toInt() - 1,
    'sourceLineIndexEnd': r['line_index_1_end'] == null ? null : (r['line_index_1_end'] as num).toInt() - 1,
    'targetTitle': stripExt(p.basename(r['path_2'] as String)).trim(),
    'targetLineIndex': (r['line_index_2'] as num).toInt() - 1,
    'targetLineIndexEnd': r['line_index_2_end'] == null ? null : (r['line_index_2_end'] as num).toInt() - 1,
    'connectionType': inline ? 'LINKER' : (type == 'LINKER' ? 'COMMENTARY' : type),
    'anchorStart': start,
    'anchorEnd': end,
  };
}

String key(Map<String, Object?> m) => [for (final k in ['sourceTitle', 'sourceLineIndex', 'sourceLineIndexEnd', 'targetTitle', 'targetLineIndex', 'targetLineIndexEnd', 'connectionType', 'anchorStart', 'anchorEnd']) '${m[k]}'].join('|');

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  final rt = env['OTZ_LINKER_RT'];
  final slice = env['OTZ_LINKER_SLICE'];
  final mode = env['OTZ_RT_EXPECT'] ?? 'all';
  final skip = rt == null || slice == null || env['OTZ_APP_FLAVOR'] == null ? 'set OTZ_LINKER_RT, OTZ_LINKER_SLICE and OTZ_APP_FLAVOR' : null;

  test('every record of the tool\'s files became the user_link row it says ($mode, ${isStable ? 'stable' : 'dev'})', skip: skip, () async {
    final temp = await Directory.systemTemp.createTemp('linker_rt_');
    Directory(p.join(temp.path, 'library')).createSync(recursive: true);
    final officialPath = p.join(temp.path, 'library', 'seforim.db');
    File(slice!).copySync(officialPath);
    await Settings.init(cacheProvider: MemoryCacheProvider());
    await Settings.setValue(SettingsRepository.keyDbEffectivePath, officialPath);
    await Settings.setValue<String>(SettingsRepository.keyLibraryPath, p.join(temp.path, 'library'));
    await Settings.setValue<String>(SettingsRepository.keyLibraryFolderName, '');
    await UserBooksDatabaseHolder.instance.close();
    AppPaths.debugOverrideDataRootPath(p.join(temp.path, 'data'));
    final userRepo = await UserBooksDatabaseHolder.instance.repository;
    final officialDb = MyDatabase.withPath(officialPath, readOnly: true, official: true);
    await LibraryProviderManager.instance.initialize();
    try {
      final folder = Directory(p.join(temp.path, 'books', 'rt'))..createSync(recursive: true);
      final linkFiles = <String, List<Map<String, Object?>>>{};
      for (final f in Directory(rt!).listSync().whereType<File>()) {
        File(f.path).copySync(p.join(folder.path, p.basename(f.path)));
        final name = p.basename(f.path);
        if (name.endsWith('_links.json')) {
          linkFiles[name.substring(0, name.length - '_links.json'.length)] = (jsonDecode(f.readAsStringSync()) as List).cast<Map<String, Object?>>();
        }
      }
      final scan = await DatabaseLibraryProvider.instance.scanAndAddExternalBooksFromFolder(folder.path, 'rt', userRepo);
      final db = await userRepo.database.database;
      final rows = [
        for (final r in db.select(
          'SELECT sourceTitle, sourceLineIndex, sourceLineIndexEnd, targetTitle, targetLineIndex, targetLineIndexEnd, connectionType, anchorStart, anchorEnd, source FROM user_link',
        ))
          {for (final k in r.keys) k: r[k]},
      ];
      final gotKeys = rows.map(key).toList()..sort();
      final out = <String, Object?>{
        'flavor': isStable ? 'stable' : 'dev',
        'mode': mode,
        'books added': scan.addedBooks,
        'failedBooks': scan.failedBooks,
        'failedDetails': [for (final (t, m) in scan.failedDetails) '$t: $m'],
        'files': {for (final e in linkFiles.entries) e.key: e.value.length},
        'user_link rows': rows.length,
      };

      // which files are expected to land: with INLINE_LINKER in a STABLE Otzaria the whole file is rejected
      bool fileHasInline(List<Map<String, Object?>> rs) => rs.any((r) => '${r['Conection Type']}'.trim().toUpperCase().replaceAll(RegExp(r'[\s-]+'), '_') == 'INLINE_LINKER');
      final want = <String>[];
      final droppedFiles = <String>[];
      for (final e in linkFiles.entries) {
        if (isStable && fileHasInline(e.value)) {
          droppedFiles.add(e.key);
          continue;
        }
        want.addAll(e.value.map((r) => key(expected(e.key, r))));
      }
      want.sort();
      out['expected rows'] = want.length;
      out['dropped files (stable rejects INLINE_LINKER)'] = droppedFiles;

      // 1) the same multiset of rows (duplicate identical records collapse in the importer: compare as sets, and report the counts)
      final gotSet = gotKeys.toSet();
      final wantSet = want.toSet();
      out['missing in app'] = wantSet.difference(gotSet).take(10).toList();
      out['extra in app'] = gotSet.difference(wantSet).take(10).toList();
      expect(wantSet.difference(gotSet), isEmpty, reason: 'records the file has and the app did not keep');
      expect(gotSet.difference(wantSet), isEmpty, reason: 'rows the app has and no record says');

      // 2) the base book's commentary panel / links panel shows the link on its line, for a sample of every kind
      final lib = await userRepo.getAllBooksLean();
      final meta = {for (final b in lib) b.title: b};
      var checked = 0;
      final shown = <String, int>{'commentary panel': 0, 'links panel': 0};
      for (final e in linkFiles.entries) {
        if (isStable && fileHasInline(e.value)) continue;
        final b = meta[e.key]!;
        final links = await loadUserLinksForBook(bookTitle: e.key, bookCategoryId: b.categoryId, source: BookSource.user, startLineIndex: 0, endLineIndex: 5000);
        final commentators = await loadUserCommentatorTitles(bookTitle: e.key, bookCategoryId: b.categoryId, source: BookSource.user);
        final byLine = buildLinksByLineMap(links);
        for (final r in e.value) {
          final ex = expected(e.key, r);
          final line1 = (ex['sourceLineIndex'] as int) + 1;
          final panel = computeVisibleLinks(links: links, visibleIndices: [line1 - 1], selectedIndices: {line1 - 1}, linksByLine: byLine);
          final commentaries = await getLinksforIndexs(indexes: [line1 - 1], links: links, commentatorsToShow: commentators);
          final isCommentary = ex['connectionType'] == 'COMMENTARY' || ex['connectionType'] == 'FOOTNOTES' || ex['connectionType'] == 'TARGUM';
          final inPane = (isCommentary ? commentaries : panel).any((l) => l.path2.startsWith(ex['targetTitle'] as String) && l.index2 == (ex['targetLineIndex'] as int) + 1);
          if (!inPane) {
            out['not shown'] = [...(out['not shown'] as List? ?? const []), '${e.key}:$line1 -> ${ex['targetTitle']}:${(ex['targetLineIndex'] as int) + 1} ${ex['connectionType']}'];
          } else {
            shown[isCommentary ? 'commentary panel' : 'links panel'] = shown[isCommentary ? 'commentary panel' : 'links panel']! + 1;
          }
          checked++;
        }
      }
      out['panel check'] = {'records checked': checked, ...shown};
      expect(out['not shown'], isNull, reason: 'a record the app kept but its panel does not show');

      final o = env['OTZ_LINKER_OUT'];
      if (o != null) File(o).writeAsStringSync(const JsonEncoder.withIndent('  ').convert(out));
      // print once, so the run log carries the evidence
      // ignore: avoid_print
      print('RT-RESULT ${jsonEncode(out)}');
    } finally {
      officialDb.close();
      await UserBooksDatabaseHolder.instance.close();
      LibraryProviderManager.instance.resetForTesting();
      FileSystemLibraryProvider.instance.resetForTesting();
      DatabaseLibraryProvider.instance.clearCache();
      try {
        await temp.delete(recursive: true);
      } catch (_) {}
    }
  });
}
