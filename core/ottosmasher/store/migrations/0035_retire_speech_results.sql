-- Old rhythm hits have no target positions. Retire only speech search tabs.
DELETE FROM result_set WHERE kind = 'speech';
