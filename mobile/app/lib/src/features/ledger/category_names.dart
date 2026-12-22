import 'package:flutter/widgets.dart';
import 'package:smartspend_api/smartspend_api.dart';

import 'offline/offline_rules.dart';

/// How a category is written on the screen (decision 0088). The server stores and compares the Arabic name; only what
/// the person reads follows the interface language, so a name shown is never a value sent. The English names are
/// generated from the server's own lists (`category_names.g.dart`); a category the person made keeps their word.

/// The subcategory that only says «nothing more specific».
bool isGeneralSub(String? sub) {
  final name = sub?.trim() ?? '';
  return name.isEmpty || name == 'عام' || name == 'General';
}

String categoryName(String name, {required bool arabic}) =>
    arabic ? name : categoryNamesEn[name.trim()] ?? name;

String subCategoryName(String category, String sub, {required bool arabic}) =>
    arabic ? sub : subCategoryNamesEn[category.trim()]?[sub.trim()] ?? sub;

/// A category with its subcategory, when that says more than «عام»: «مواصلات/مترو», «Transport/Metro».
String filingName(
  String category,
  String? sub, {
  required bool arabic,
  String separator = '/',
}) {
  final name = categoryName(category, arabic: arabic);
  return isGeneralSub(sub)
      ? name
      : '$name$separator${subCategoryName(category, sub!.trim(), arabic: arabic)}';
}

/// A name the server gave without saying which category it sits under: a category's, a subcategory's, or the person's
/// own words, which stay as they are.
String looseName(String name, {required bool arabic}) {
  if (arabic) return name;
  final key = name.trim();
  if (categoryNamesEn[key] case final english?) return english;
  for (final subs in subCategoryNamesEn.values) {
    if (subs[key] case final english?) return english;
  }
  return name;
}

/// Whether [query] is part of the category's or subcategory's name in either language: «Food» finds «أكل وشرب».
bool filingMatches(String category, String? sub, String query) {
  final wanted = _folded(query);
  if (wanted.isEmpty) return true;
  return [
    category,
    categoryName(category, arabic: false),
    if (sub != null) ...[sub, subCategoryName(category, sub, arabic: false)],
  ].any((name) => _folded(name).contains(wanted));
}

String _folded(String text) => normalizeArabic(text).toLowerCase();

extension CategoryNamesContext on BuildContext {
  bool get readsArabic => Localizations.localeOf(this).languageCode != 'en';

  String categoryText(String name) => categoryName(name, arabic: readsArabic);

  String subCategoryText(String category, String sub) =>
      subCategoryName(category, sub, arabic: readsArabic);

  String looseText(String name) => looseName(name, arabic: readsArabic);

  String filingText(String category, String? sub, {String separator = '/'}) =>
      filingName(category, sub, arabic: readsArabic, separator: separator);
}

/// The title the app gives the budget of all spending. It is stored in Arabic whatever the interface language is.
const storedOverallBudgetTitle = 'الميزانية العامة';
const _overallBudgetTitleEn = 'Overall budget';

/// A budget's title on the screen: a title that is only its category's name (or the overall budget's) follows the
/// language; words the person typed stay theirs.
String budgetTitle(String title, {required bool arabic}) =>
    !arabic && title.trim() == storedOverallBudgetTitle
    ? _overallBudgetTitleEn
    : categoryName(title, arabic: arabic);

/// What to store for a title in the form: the name of one of [categories] goes back to the stored one.
String storedBudgetTitle(String typed, Iterable<String> categories) {
  if (typed == _overallBudgetTitleEn) return storedOverallBudgetTitle;
  return categories
          .where((name) => categoryName(name, arabic: false) == typed)
          .firstOrNull ??
      typed;
}
