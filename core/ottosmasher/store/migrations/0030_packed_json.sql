-- DECISIONS §11. Keep identifiers, predicates, timestamps and rowids unchanged.
UPDATE job SET params=otto_pack(params), result=otto_pack(result);
UPDATE measure_run SET inputs=otto_pack(inputs), result=otto_pack(result);
UPDATE edit_change SET before=otto_pack(before), after=otto_pack(after);

CREATE TRIGGER pack_job_insert AFTER INSERT ON job
WHEN (typeof(NEW.params)='text' AND length(NEW.params)>=86)
  OR (typeof(NEW.result)='text' AND length(NEW.result)>=86)
BEGIN
  UPDATE job SET params=otto_pack(NEW.params), result=otto_pack(NEW.result)
    WHERE rowid=NEW.rowid AND (typeof(otto_pack(NEW.params))='blob' AND typeof(NEW.params)='text'
      OR typeof(otto_pack(NEW.result))='blob' AND typeof(NEW.result)='text');
END;

CREATE TRIGGER pack_job_update AFTER UPDATE OF params, result ON job
WHEN (typeof(NEW.params)='text' AND length(NEW.params)>=86)
  OR (typeof(NEW.result)='text' AND length(NEW.result)>=86)
BEGIN
  UPDATE job SET params=otto_pack(NEW.params), result=otto_pack(NEW.result)
    WHERE rowid=NEW.rowid AND (typeof(otto_pack(NEW.params))='blob' AND typeof(NEW.params)='text'
      OR typeof(otto_pack(NEW.result))='blob' AND typeof(NEW.result)='text');
END;

CREATE TRIGGER pack_measure_run_insert AFTER INSERT ON measure_run
WHEN (typeof(NEW.inputs)='text' AND length(NEW.inputs)>=86)
  OR (typeof(NEW.result)='text' AND length(NEW.result)>=86)
BEGIN
  UPDATE measure_run SET inputs=otto_pack(NEW.inputs), result=otto_pack(NEW.result)
    WHERE rowid=NEW.rowid AND (typeof(otto_pack(NEW.inputs))='blob' AND typeof(NEW.inputs)='text'
      OR typeof(otto_pack(NEW.result))='blob' AND typeof(NEW.result)='text');
END;

CREATE TRIGGER pack_measure_run_update AFTER UPDATE OF inputs, result ON measure_run
WHEN (typeof(NEW.inputs)='text' AND length(NEW.inputs)>=86)
  OR (typeof(NEW.result)='text' AND length(NEW.result)>=86)
BEGIN
  UPDATE measure_run SET inputs=otto_pack(NEW.inputs), result=otto_pack(NEW.result)
    WHERE rowid=NEW.rowid AND (typeof(otto_pack(NEW.inputs))='blob' AND typeof(NEW.inputs)='text'
      OR typeof(otto_pack(NEW.result))='blob' AND typeof(NEW.result)='text');
END;

CREATE TRIGGER pack_edit_change_insert AFTER INSERT ON edit_change
WHEN (typeof(NEW.before)='text' AND length(NEW.before)>=86)
  OR (typeof(NEW.after)='text' AND length(NEW.after)>=86)
BEGIN
  UPDATE edit_change SET before=otto_pack(NEW.before), after=otto_pack(NEW.after)
    WHERE rowid=NEW.rowid AND (typeof(otto_pack(NEW.before))='blob' AND typeof(NEW.before)='text'
      OR typeof(otto_pack(NEW.after))='blob' AND typeof(NEW.after)='text');
END;

CREATE TRIGGER pack_edit_change_update AFTER UPDATE OF before, after ON edit_change
WHEN (typeof(NEW.before)='text' AND length(NEW.before)>=86)
  OR (typeof(NEW.after)='text' AND length(NEW.after)>=86)
BEGIN
  UPDATE edit_change SET before=otto_pack(NEW.before), after=otto_pack(NEW.after)
    WHERE rowid=NEW.rowid AND (typeof(otto_pack(NEW.before))='blob' AND typeof(NEW.before)='text'
      OR typeof(otto_pack(NEW.after))='blob' AND typeof(NEW.after)='text');
END;
