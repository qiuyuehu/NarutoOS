package task.commands
{
    import flash.events.EventDispatcher;

    public final class RequestRewardTaskCommand extends EventDispatcher
    {
        public var id:int;

        public function RequestRewardTaskCommand(id:int) { this.id = id; }
    }
}
