/// The SmartSpend API as the mobile app sees it: the procedure catalog generated from `api/router.ts` and a tRPC
/// client that calls it over HTTP.
library;

export 'src/api_exception.dart';
export 'src/generated/category_names.g.dart';
export 'src/generated/contracts.g.dart';
export 'src/generated/procedures.g.dart';
export 'src/json_parse.dart';
export 'src/procedure.dart';
export 'src/server_events.dart';
export 'src/trpc_client.dart';
