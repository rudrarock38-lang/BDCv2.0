import React, { useState, useEffect } from 'react';
import { api } from '../../api/client';
import { Subject, Topic } from '../../types';
import { ConfirmModal } from '../common/ConfirmModal';
import {
  BookOpen,
  Plus,
  Edit2,
  Trash2,
  X,
  CheckCircle2,
  AlertCircle,
  Layers
} from 'lucide-react';

export const SubjectsTopics: React.FC = () => {
  const [subjects, setSubjects] = useState<Subject[]>([]);
  const [topics, setTopics] = useState<Topic[]>([]);
  const [selectedSubjectId, setSelectedSubjectId] = useState<string>('');
  const [loading, setLoading] = useState(true);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; message: string } | null>(null);

  // Subject Modal
  const [showSubModal, setShowSubModal] = useState(false);
  const [isEditingSub, setIsEditingSub] = useState(false);
  const [subName, setSubName] = useState('');
  const [subCode, setSubCode] = useState('');
  const [subDesc, setSubDesc] = useState('');

  // Topic Modal
  const [showTopicModal, setShowTopicModal] = useState(false);
  const [isEditingTopic, setIsEditingTopic] = useState(false);
  const [selectedTopic, setSelectedTopic] = useState<Topic | null>(null);
  const [topicName, setTopicName] = useState('');
  const [topicDesc, setTopicDesc] = useState('');

  // In-app Delete Confirmation States
  const [subToDelete, setSubToDelete] = useState<{ id: string; name: string } | null>(null);
  const [topicToDelete, setTopicToDelete] = useState<Topic | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);

  useEffect(() => {
    loadAll();
    const handleCloudHydrated = () => {
      void loadAll();
    };
    window.addEventListener('pariksha:cloud-hydrated', handleCloudHydrated);
    return () => {
      window.removeEventListener('pariksha:cloud-hydrated', handleCloudHydrated);
    };
  }, []);

  const loadAll = async () => {
    setLoading(true);
    try {
      const [subs, tops] = await Promise.all([api.getSubjects(), api.getTopics()]);
      setSubjects(subs);
      setTopics(tops);
      if (subs.length > 0 && !selectedSubjectId) {
        setSelectedSubjectId(subs[0].id);
      }
    } catch (err: any) {
      setFeedback({ type: 'error', message: err.message || 'Failed to load subjects and topics' });
    } finally {
      setLoading(false);
    }
  };

  const handleOpenAddSub = () => {
    setIsEditingSub(false);
    setSubName('');
    setSubCode('');
    setSubDesc('');
    setShowSubModal(true);
  };

  const handleSaveSub = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      if (isEditingSub) {
        await api.updateSubject(selectedSubjectId, { name: subName, code: subCode, description: subDesc });
        setFeedback({ type: 'success', message: `Subject "${subName}" updated successfully.` });
      } else {
        const created = await api.createSubject({ name: subName, code: subCode, description: subDesc });
        setSelectedSubjectId(created.id);
        setFeedback({ type: 'success', message: `Subject "${subName}" created successfully.` });
      }
      setShowSubModal(false);
      loadAll();
    } catch (err: any) {
      setFeedback({ type: 'error', message: err.message || 'Failed to save subject' });
    }
  };

  const confirmDeleteSubject = async () => {
    if (!subToDelete) return;
    setIsDeleting(true);
    try {
      await api.deleteSubject(subToDelete.id);
      if (selectedSubjectId === subToDelete.id) {
        setSelectedSubjectId('');
      }
      setFeedback({ type: 'success', message: `Subject "${subToDelete.name}" deleted.` });
      setSubToDelete(null);
      loadAll();
    } catch (err: any) {
      setFeedback({ type: 'error', message: err.message || 'Failed to delete subject' });
    } finally {
      setIsDeleting(false);
    }
  };

  const confirmDeleteTopic = async () => {
    if (!topicToDelete) return;
    setIsDeleting(true);
    try {
      await api.deleteTopic(topicToDelete.id);
      setFeedback({ type: 'success', message: `Topic "${topicToDelete.name}" deleted.` });
      setTopicToDelete(null);
      loadAll();
    } catch (err: any) {
      setFeedback({ type: 'error', message: err.message || 'Failed to delete topic' });
    } finally {
      setIsDeleting(false);
    }
  };

  const handleDeleteSub = (id: string, name: string) => {
    setSubToDelete({ id, name });
  };

  const handleOpenAddTopic = () => {
    setIsEditingTopic(false);
    setSelectedTopic(null);
    setTopicName('');
    setTopicDesc('');
    setShowTopicModal(true);
  };

  const handleOpenEditTopic = (t: Topic) => {
    setIsEditingTopic(true);
    setSelectedTopic(t);
    setTopicName(t.name);
    setTopicDesc(t.description || '');
    setShowTopicModal(true);
  };

  const handleSaveTopic = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedSubjectId) return;
    try {
      if (isEditingTopic && selectedTopic) {
        await api.updateTopic(selectedTopic.id, { name: topicName, description: topicDesc });
        setFeedback({ type: 'success', message: `Topic "${topicName}" updated.` });
      } else {
        await api.createTopic({ subject_id: selectedSubjectId, name: topicName, description: topicDesc });
        setFeedback({ type: 'success', message: `Topic "${topicName}" added.` });
      }
      setShowTopicModal(false);
      loadAll();
    } catch (err: any) {
      setFeedback({ type: 'error', message: err.message || 'Failed to save topic' });
    }
  };

  const handleDeleteTopic = (t: Topic) => {
    setTopicToDelete(t);
  };

  const filteredTopics = topics.filter((t) => t.subject_id === selectedSubjectId);
  const activeSubject = subjects.find((s) => s.id === selectedSubjectId);

  return (
    <div className="p-3.5 sm:p-6 lg:p-8 space-y-5 sm:space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <div className="text-[11px] font-mono font-bold uppercase tracking-wider text-blue-700">
            Curriculum & Taxonomy
          </div>
          <h1 className="text-2xl sm:text-[28px] font-display font-extrabold text-slate-900 tracking-tight mt-0.5">
            Subjects & Topics
          </h1>
          <p className="text-xs text-slate-500 mt-0.5">
            Organize questions into structured examination disciplines and sub-topics.
          </p>
        </div>

        <div className="flex items-center space-x-2 w-full sm:w-auto">
          <button
            type="button"
            onClick={handleOpenAddSub}
            className="w-full sm:w-auto justify-center min-h-[44px] px-4 py-2.5 bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold rounded-xl shadow-xs flex items-center space-x-1.5 transition cursor-pointer whitespace-nowrap shrink-0"
          >
            <Plus className="w-4 h-4 shrink-0" />
            <span>Add Subject</span>
          </button>
        </div>
      </div>

      {feedback && (
        <div
          className={`p-3.5 rounded-xl border text-xs font-semibold flex items-center justify-between gap-2 ${
            feedback.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
              : 'bg-rose-50 border-rose-200 text-rose-800'
          }`}
        >
          <div className="flex items-center space-x-2">
            {feedback.type === 'success' ? (
              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
            ) : (
              <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
            )}
            <span>{feedback.message}</span>
          </div>
          <button
            type="button"
            onClick={() => setFeedback(null)}
            className="text-current opacity-70 hover:opacity-100 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="bg-white rounded-2xl border border-slate-200 shadow-2xs overflow-hidden">
          <div className="p-4 bg-slate-50 border-b border-slate-200 flex items-center justify-between">
            <h3 className="text-xs font-bold uppercase tracking-wider text-slate-700 flex items-center space-x-2">
              <BookOpen className="w-4 h-4 text-indigo-600" />
              <span>Subjects ({subjects.length})</span>
            </h3>
          </div>

          <div className="divide-y divide-slate-100 max-h-[260px] lg:max-h-[550px] overflow-y-auto">
            {loading ? (
              <div className="p-8 text-center text-xs text-slate-400">Loading subjects...</div>
            ) : subjects.length === 0 ? (
              <div className="p-8 text-center text-xs text-slate-400">No subjects created yet.</div>
            ) : (
              subjects.map((sub) => {
                const isSelected = sub.id === selectedSubjectId;
                return (
                  <div
                    key={sub.id}
                    onClick={() => setSelectedSubjectId(sub.id)}
                    className={`p-3.5 sm:p-4 cursor-pointer transition flex items-center justify-between gap-2 ${
                      isSelected ? 'bg-indigo-50 text-indigo-950 ring-1 ring-inset ring-indigo-200' : 'hover:bg-slate-50'
                    }`}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="font-bold text-xs text-slate-900 truncate">{sub.name}</div>
                      <div className="text-[11px] text-slate-500 space-x-1.5 mt-0.5 tabular-nums">
                        {sub.code && <span className="font-mono font-semibold text-slate-700">{sub.code} ·</span>}
                        <span>{sub.question_count || 0} Questions</span>
                      </div>
                    </div>

                    <div className="flex items-center space-x-1 shrink-0">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setSelectedSubjectId(sub.id);
                          setSubName(sub.name);
                          setSubCode(sub.code || '');
                          setSubDesc(sub.description || '');
                          setIsEditingSub(true);
                          setShowSubModal(true);
                        }}
                        className="p-2 min-h-[44px] min-w-[44px] sm:min-h-[36px] sm:min-w-[36px] flex items-center justify-center text-slate-400 hover:text-blue-600 rounded-lg hover:bg-blue-50 cursor-pointer"
                        title="Edit Subject"
                      >
                        <Edit2 className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          handleDeleteSub(sub.id, sub.name);
                        }}
                        className="p-2 min-h-[44px] min-w-[44px] sm:min-h-[36px] sm:min-w-[36px] flex items-center justify-center text-slate-400 hover:text-rose-600 rounded-lg hover:bg-rose-50 cursor-pointer"
                        title="Delete Subject"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>

        <div className="lg:col-span-2 bg-white rounded-2xl border border-slate-200 shadow-2xs overflow-hidden">
          <div className="p-4 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-xs font-bold uppercase tracking-wider text-slate-700 flex items-center space-x-2">
                <Layers className="w-4 h-4 text-indigo-600" />
                <span>Topics in {activeSubject?.name || 'Selected Subject'}</span>
              </h3>
              <p className="text-[11px] text-slate-400 mt-0.5">
                {activeSubject?.description || 'No description provided'}
              </p>
            </div>

            {selectedSubjectId && (
              <button
                type="button"
                onClick={handleOpenAddTopic}
                className="min-h-[44px] px-3.5 py-2 bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold rounded-xl shadow-2xs flex items-center space-x-1.5 transition cursor-pointer whitespace-nowrap shrink-0"
              >
                <Plus className="w-3.5 h-3.5 shrink-0" />
                <span>Add Topic</span>
              </button>
            )}
          </div>

          <div className="p-4">
            {filteredTopics.length === 0 ? (
              <div className="p-12 text-center text-xs text-slate-400 border border-dashed border-slate-200 rounded-xl">
                No topics added under this subject yet. Click &quot;+ Add Topic&quot; to create one.
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {filteredTopics.map((t) => (
                  <div
                    key={t.id}
                    className="p-3.5 rounded-xl border border-slate-200 hover:border-slate-300 bg-slate-50/50 flex flex-col justify-between"
                  >
                    <div>
                      <div className="flex items-start justify-between gap-2">
                        <h4 className="font-bold text-xs text-slate-900 pt-1">{t.name}</h4>
                        <div className="flex items-center space-x-1 shrink-0">
                          <button
                            type="button"
                            onClick={() => handleOpenEditTopic(t)}
                            className="p-2 min-h-[44px] min-w-[44px] sm:min-h-[36px] sm:min-w-[36px] flex items-center justify-center text-slate-400 hover:text-blue-600 rounded-lg hover:bg-blue-50 cursor-pointer"
                            title="Edit Topic"
                          >
                            <Edit2 className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDeleteTopic(t)}
                            className="p-2 min-h-[44px] min-w-[44px] sm:min-h-[36px] sm:min-w-[36px] flex items-center justify-center text-slate-400 hover:text-rose-600 rounded-lg hover:bg-rose-50 cursor-pointer"
                            title="Delete Topic"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                      <p className="text-[11px] text-slate-500 mt-1 line-clamp-2">
                        {t.description || 'General topic module'}
                      </p>
                    </div>

                    <div className="mt-3 pt-2 border-t border-slate-200/60 text-[10px] text-slate-400 font-mono">
                      {t.question_count || 0} Questions Assigned
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>

      {showSubModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4">
          <div className="bg-white rounded-2xl max-w-sm w-full max-h-[92dvh] overflow-y-auto border border-slate-200 shadow-2xl p-4 sm:p-6">
            <div className="flex items-center justify-between pb-3 mb-4 border-b border-slate-100">
              <h3 className="font-bold text-base text-slate-900">
                {isEditingSub ? 'Edit Subject' : 'Add New Subject'}
              </h3>
              <button
                type="button"
                onClick={() => setShowSubModal(false)}
                className="min-h-[40px] min-w-[40px] flex items-center justify-center text-slate-400 hover:text-slate-700 cursor-pointer rounded-lg"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSaveSub} className="space-y-3">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Subject Name *</label>
                <input
                  type="text"
                  required
                  value={subName}
                  onChange={(e) => setSubName(e.target.value)}
                  placeholder="e.g. General Science"
                  className="w-full min-h-[44px] px-3 py-2 border border-slate-300 rounded-xl text-sm sm:text-xs"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Subject Code *</label>
                <input
                  type="text"
                  required
                  value={subCode}
                  onChange={(e) => setSubCode(e.target.value)}
                  placeholder="e.g. SCI-01"
                  className="w-full min-h-[44px] px-3 py-2 border border-slate-300 rounded-xl text-sm sm:text-xs font-mono"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Description</label>
                <textarea
                  rows={2}
                  value={subDesc}
                  onChange={(e) => setSubDesc(e.target.value)}
                  placeholder="Description of the subject curriculum..."
                  className="w-full px-3 py-2 border border-slate-300 rounded-xl text-sm sm:text-xs"
                />
              </div>

              <div className="pt-2 flex justify-end space-x-2">
                <button
                  type="button"
                  onClick={() => setShowSubModal(false)}
                  className="min-h-[44px] px-4 py-2 border border-slate-300 text-xs font-bold rounded-xl text-slate-700 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="min-h-[44px] px-4 py-2 bg-indigo-600 text-white text-xs font-bold rounded-xl cursor-pointer"
                >
                  Save Subject
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {showTopicModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4">
          <div className="bg-white rounded-2xl max-w-sm w-full max-h-[92dvh] overflow-y-auto border border-slate-200 shadow-2xl p-4 sm:p-6">
            <div className="flex items-center justify-between pb-3 mb-4 border-b border-slate-100">
              <h3 className="font-bold text-base text-slate-900">
                {isEditingTopic ? 'Edit Topic' : 'Add Topic to Subject'}
              </h3>
              <button
                type="button"
                onClick={() => setShowTopicModal(false)}
                className="min-h-[40px] min-w-[40px] flex items-center justify-center text-slate-400 hover:text-slate-700 cursor-pointer rounded-lg"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSaveTopic} className="space-y-3">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Topic Name *</label>
                <input
                  type="text"
                  required
                  value={topicName}
                  onChange={(e) => setTopicName(e.target.value)}
                  placeholder="e.g. Modern Indian History"
                  className="w-full min-h-[44px] px-3 py-2 border border-slate-300 rounded-xl text-sm sm:text-xs"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Description</label>
                <textarea
                  rows={2}
                  value={topicDesc}
                  onChange={(e) => setTopicDesc(e.target.value)}
                  placeholder="Key concepts or syllabus scope..."
                  className="w-full px-3 py-2 border border-slate-300 rounded-xl text-sm sm:text-xs"
                />
              </div>

              <div className="pt-2 flex justify-end space-x-2">
                <button
                  type="button"
                  onClick={() => setShowTopicModal(false)}
                  className="min-h-[44px] px-4 py-2 border border-slate-300 text-xs font-bold rounded-xl text-slate-700 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="min-h-[44px] px-4 py-2 bg-indigo-600 text-white text-xs font-bold rounded-xl cursor-pointer"
                >
                  Save Topic
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      <ConfirmModal
        isOpen={Boolean(subToDelete)}
        title="Delete Subject"
        message={`Are you sure you want to delete subject "${subToDelete?.name}"? All topics under this subject will also be deleted.`}
        confirmText="Yes, Delete Subject"
        loading={isDeleting}
        onConfirm={confirmDeleteSubject}
        onCancel={() => setSubToDelete(null)}
      />

      <ConfirmModal
        isOpen={Boolean(topicToDelete)}
        title="Delete Topic"
        message={`Are you sure you want to delete topic "${topicToDelete?.name}"?`}
        confirmText="Yes, Delete Topic"
        loading={isDeleting}
        onConfirm={confirmDeleteTopic}
        onCancel={() => setTopicToDelete(null)}
      />
    </div>
  );
};
